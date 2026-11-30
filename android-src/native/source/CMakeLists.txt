cmake_minimum_required(VERSION 3.22)
project(kitta_native LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(LIBDIR "${CMAKE_CURRENT_SOURCE_DIR}/../libs")

foreach(LIB ggml-base ggml-cpu ggml llama mtmd)
    add_library(${LIB} SHARED IMPORTED)
    set_target_properties(${LIB} PROPERTIES
        IMPORTED_LOCATION "${LIBDIR}/lib${LIB}.so"
    )
endforeach()

add_library(kitta_native SHARED kitta_native.cpp)

target_include_directories(kitta_native PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/../include"
    "${CMAKE_CURRENT_SOURCE_DIR}/../include/ggml"
)

target_link_libraries(kitta_native PRIVATE
    llama
    mtmd
    ggml
    ggml-cpu
    ggml-base
    log
    android
)
