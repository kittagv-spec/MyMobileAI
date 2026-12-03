#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include <cstring>

#include "llama.h"

#define LOG_TAG "KittaNative"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)

static llama_model* g_model = nullptr;
static llama_context* g_ctx = nullptr;
static llama_sampler* g_sampler = nullptr;
static std::mutex g_mutex;            // protects g_model/g_ctx/g_sampler handle swaps only
static std::atomic<int> g_generation_active{0}; // increments while a generation is in flight
static std::atomic<bool> g_interrupt{false};
static bool g_backend_initialized = false;

static jobject g_activity = nullptr;
static JavaVM* g_vm = nullptr;

static size_t validUtf8PrefixLength(const std::string& s)
{
    size_t i = 0;
    const size_t n = s.size();
    while (i < n) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t seqLen = 0;
        if (c < 0x80) seqLen = 1;
        else if ((c & 0xE0) == 0xC0) seqLen = 2;
        else if ((c & 0xF0) == 0xE0) seqLen = 3;
        else if ((c & 0xF8) == 0xF0) seqLen = 4;
        else { i += 1; continue; }
        if (i + seqLen > n) break;
        i += seqLen;
    }
    return i;
}

static void callbackString(const char* method, const char* requestId, const char* message)
{
    if (!g_vm || !g_activity) return;
    JNIEnv* env = nullptr;
    bool attached = false;
    jint result = g_vm->GetEnv((void**)&env, JNI_VERSION_1_6);
    if (result == JNI_EDETACHED) {
        if (g_vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    jclass cls = env->GetObjectClass(g_activity);
    if (cls) {
        jmethodID mid = env->GetMethodID(cls, method, "(Ljava/lang/String;Ljava/lang/String;)V");
        if (mid) {
            jstring id = env->NewStringUTF(requestId ? requestId : "");
            jstring text = env->NewStringUTF(message ? message : "");
            env->CallVoidMethod(g_activity, mid, id, text);
            env->DeleteLocalRef(id);
            env->DeleteLocalRef(text);
        }
        env->DeleteLocalRef(cls);
    }
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (attached) g_vm->DetachCurrentThread();
}

static void callbackDone(const char* requestId)
{
    if (!g_vm || !g_activity) return;
    JNIEnv* env = nullptr;
    bool attached = false;
    jint result = g_vm->GetEnv((void**)&env, JNI_VERSION_1_6);
    if (result == JNI_EDETACHED) {
        if (g_vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    jclass cls = env->GetObjectClass(g_activity);
    if (cls) {
        jmethodID mid = env->GetMethodID(cls, "onNativeDone", "(Ljava/lang/String;)V");
        if (mid) {
            jstring id = env->NewStringUTF(requestId ? requestId : "");
            env->CallVoidMethod(g_activity, mid, id);
            env->DeleteLocalRef(id);
        }
        env->DeleteLocalRef(cls);
    }
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (attached) g_vm->DetachCurrentThread();
}

static std::string fromJava(JNIEnv* env, jstring value)
{
    if (!value) return "";
    const char* chars = env->GetStringUTFChars(value, nullptr);
    if (!chars) return "";
    std::string result(chars);
    env->ReleaseStringUTFChars(value, chars);
    return result;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_ai_kitta_mobile_MainActivity_nativeLoadModel(
    JNIEnv* env, jobject activity, jstring modelPath, jint contextLimit)
{
    std::lock_guard<std::mutex> lock(g_mutex);

    if (g_activity) env->DeleteGlobalRef(g_activity);
    g_activity = env->NewGlobalRef(activity);
    env->GetJavaVM(&g_vm);

    if (g_sampler) { llama_sampler_free(g_sampler); g_sampler = nullptr; }
    if (g_ctx) { llama_free(g_ctx); g_ctx = nullptr; }
    if (g_model) { llama_model_free(g_model); g_model = nullptr; }

    std::string path = fromJava(env, modelPath);
    if (path.empty()) return JNI_FALSE;

    if (!g_backend_initialized) {
        llama_backend_init();
        g_backend_initialized = true;
    }

    llama_model_params modelParams = llama_model_default_params();
    g_model = llama_model_load_from_file(path.c_str(), modelParams);
    if (!g_model) return JNI_FALSE;

    llama_context_params ctxParams = llama_context_default_params();
    ctxParams.n_ctx = contextLimit > 0 ? (uint32_t)contextLimit : 4096;
    ctxParams.n_batch = 512;
    ctxParams.n_threads = 4;
    ctxParams.n_threads_batch = 4;

    g_ctx = llama_init_from_model(g_model, ctxParams);
    if (!g_ctx) {
        llama_model_free(g_model);
        g_model = nullptr;
        return JNI_FALSE;
    }

    g_sampler = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(g_sampler, llama_sampler_init_penalties(llama_vocab_n_tokens(llama_model_get_vocab(g_model)), 64, 1.15f, 0.0f, 0.0f));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_top_p(0.90f, 1));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_temp(0.20f));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_dist(42));

    LOGI("Model loaded: %s", path.c_str());
    return JNI_TRUE;
}

extern "C" JNIEXPORT void JNICALL
Java_ai_kitta_mobile_MainActivity_nativeUnloadModel(
    JNIEnv* env, jobject activity)
{
    g_interrupt = true;

    // Wait briefly for an in-flight generation to observe the interrupt flag
    // and exit its loop, then free handles under the mutex. This avoids
    // blocking for the entire duration of a long generation.
    for (int i = 0; i < 100 && g_generation_active.load() > 0; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }

    std::lock_guard<std::mutex> lock(g_mutex);

    if (g_sampler) { llama_sampler_free(g_sampler); g_sampler = nullptr; }
    if (g_ctx) { llama_free(g_ctx); g_ctx = nullptr; }
    if (g_model) { llama_model_free(g_model); g_model = nullptr; }
    if (g_activity) { env->DeleteGlobalRef(g_activity); g_activity = nullptr; }
    if (g_backend_initialized) { llama_backend_free(); g_backend_initialized = false; }
    LOGI("Model unloaded");
}

extern "C" JNIEXPORT jboolean JNICALL
Java_ai_kitta_mobile_MainActivity_nativeGenerate(
    JNIEnv* env, jobject activity, jstring requestIdText, jstring promptText, jint maxTokensArg)
{
    // Capture handles under the mutex, then release it before the generation
    // loop so nativeUnloadModel() is not blocked for the entire generation.
    std::string requestId = fromJava(env, requestIdText);
    llama_model* model = nullptr;
    llama_context* ctx = nullptr;
    llama_sampler* sampler = nullptr;
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        if (!g_model || !g_ctx || !g_sampler) {
            callbackString("onNativeError", requestId.c_str(), "Native model is not loaded.");
            return JNI_FALSE;
        }
        model = g_model;
        ctx = g_ctx;
        sampler = g_sampler;
    }

    g_interrupt = false;
    g_generation_active.store(1);

    std::string prompt = fromJava(env, promptText);
    const llama_vocab* vocab = llama_model_get_vocab(model);

    std::vector<llama_token> tokens(prompt.size() + 512);
    int tokenCount = llama_tokenize(
        vocab, prompt.c_str(), (int)prompt.size(),
        tokens.data(), (int)tokens.size(), true, true);

    if (tokenCount < 0) {
        tokens.resize((size_t)-tokenCount);
        tokenCount = llama_tokenize(
            vocab, prompt.c_str(), (int)prompt.size(),
            tokens.data(), (int)tokens.size(), true, true);
    }

    if (tokenCount <= 0) {
        g_generation_active.store(0);
        callbackString("onNativeError", requestId.c_str(), "Prompt tokenization failed.");
        return JNI_FALSE;
    }

    tokens.resize(tokenCount);
    llama_memory_clear(llama_get_memory(ctx), true);
    llama_sampler_reset(sampler);

    llama_batch batch = llama_batch_init(tokenCount, 0, 1);
    for (int i = 0; i < tokenCount; ++i) {
        batch.token[i] = tokens[i];
        batch.pos[i] = i;
        batch.n_seq_id[i] = 1;
        batch.seq_id[i][0] = 0;
        batch.logits[i] = (i == tokenCount - 1);
    }
    batch.n_tokens = tokenCount;

    if (llama_decode(ctx, batch) != 0) {
        llama_batch_free(batch);
        g_generation_active.store(0);
        callbackString("onNativeError", requestId.c_str(), "Prompt evaluation failed.");
        return JNI_FALSE;
    }

    int position = tokenCount;
    const int maxTokens = maxTokensArg > 0 ? maxTokensArg : 512;
    const llama_token eos = llama_vocab_eos(vocab);
    std::string utf8Pending;

    for (int generated = 0; generated < maxTokens; ++generated) {
        if (g_interrupt.load()) break;

        llama_token token = llama_sampler_sample(sampler, ctx, -1);
        if (token == eos) break;

        char piece[256];
        int pieceLength = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, true);
        if (pieceLength > 0) {
            utf8Pending.append(piece, (size_t)pieceLength);
            size_t emitLen = validUtf8PrefixLength(utf8Pending);
            if (emitLen > 0) {
                std::string validChunk = utf8Pending.substr(0, emitLen);
                utf8Pending.erase(0, emitLen);
                callbackString("onNativeToken", requestId.c_str(), validChunk.c_str());
            }
        }

        batch.n_tokens = 1;
        batch.token[0] = token;
        batch.pos[0] = position++;
        batch.n_seq_id[0] = 1;
        batch.seq_id[0][0] = 0;
        batch.logits[0] = true;

        if (llama_decode(ctx, batch) != 0) {
            callbackString("onNativeError", requestId.c_str(), "Token generation failed.");
            break;
        }
    }

    llama_batch_free(batch);
    g_generation_active.store(0);
    callbackDone(requestId.c_str());
    return JNI_TRUE;
}

extern "C" JNIEXPORT void JNICALL
Java_ai_kitta_mobile_MainActivity_nativeInterrupt(
    JNIEnv* env, jobject activity)
{
    g_interrupt = true;
    LOGI("Generation interrupted");
}
