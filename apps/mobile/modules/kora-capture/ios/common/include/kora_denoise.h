#ifndef KORA_DENOISE_H
#define KORA_DENOISE_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct KoraDenoiser KoraDenoiser;
KoraDenoiser *kora_denoise_create(void);
void kora_denoise_free(KoraDenoiser *state);
/* One 10 ms frame: 480 samples at 48 kHz in, 160 at 16 kHz out. */
float kora_denoise_process(KoraDenoiser *state, const int16_t *input, int16_t *output);
#ifdef __cplusplus
}
#endif
#endif
