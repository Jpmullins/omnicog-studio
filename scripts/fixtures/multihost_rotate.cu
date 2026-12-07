extern "C" __global__ void rotate_and_xor(const unsigned int* input,
                                           unsigned int* output,
                                           unsigned int length,
                                           unsigned int mask) {
    const unsigned int index = blockIdx.x * blockDim.x + threadIdx.x;
    if (index < length) {
        const unsigned int value = input[index] ^ mask;
        output[index] = (value << 5) | (value >> 27);
    }
}
