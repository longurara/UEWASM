/* Game-specific hook: PUKEY_GODDESS_SHOT_TRICK (UE 5.8 AudioMixerXAudio2 / FMixerPlatformXAudio2).
   UE 5.8 keeps the mixer on the null renderer when its Windows device cache comes back without a usable default
   device, so the platform never opens an XAudio2 stream. The mixer still produces the full 48 kHz stereo float
   mix; the platform hands each finished block to FMixerPlatformXAudio2::SubmitBuffer (0x4859800), which is a
   vtable call (lookup_fn), so we replace it here and send the block straight to the page's audio output. */
#include "host.h"

void rt_set_hook(uint64_t addr, GuestFn fn);
int host_audio_open(int rate);

static int ah_rate = 48000;
static int ah_open;
static unsigned ah_blocks, ah_samples;
static float ah_peak;

static void hook_submit(CPU* c)
{
    uint64_t self = R(1), buf = R(2);
    uint32_t frames = (uint32_t)LD32(self + 0x84);
    uint32_t ch = (uint32_t)LD32(self + 0x40);
    if (ah_blocks < 2) {
        uint64_t ring = self + 0xb8;
        host_log("[ahook] submit #%u self=%llx buf=%llx frames=%u ch=%u f18=%x f38=%x f3c=%x f40=%x f44=%x f48=%x f4c=%x f70=%llx f80=%x f84=%x f88=%x f98=%x",
                 ah_blocks, (unsigned long long)self, (unsigned long long)buf, frames, ch, (unsigned)LD32(self + 0x18),
                 (unsigned)LD32(self + 0x38), (unsigned)LD32(self + 0x3c), (unsigned)LD32(self + 0x40), (unsigned)LD32(self + 0x44),
                 (unsigned)LD32(self + 0x48), (unsigned)LD32(self + 0x4c), (unsigned long long)LD64(self + 0x70),
                 (unsigned)LD32(self + 0x80), (unsigned)LD32(self + 0x84), (unsigned)LD32(self + 0x88), (unsigned)LD32(self + 0x98));
        host_log("[ahook] ring=%llx r0=%llx r8=%x r18=%x r1c=%x r20=%x r28=%llx r30=%x r34=%x r38=%llx r40=%x r44=%x r58=%x",
                 (unsigned long long)ring, (unsigned long long)LD64(ring), (unsigned)LD32(ring + 8), (unsigned)LD32(ring + 0x18),
                 (unsigned)LD32(ring + 0x1c), (unsigned)LD32(ring + 0x20), (unsigned long long)LD64(ring + 0x28), (unsigned)LD32(ring + 0x30),
                 (unsigned)LD32(ring + 0x34), (unsigned long long)LD64(ring + 0x38), (unsigned)LD32(ring + 0x40), (unsigned)LD32(ring + 0x44),
                 (unsigned)LD32(ring + 0x58));
    }
    if (buf >= 0x10000 && frames && (ch == 1 || ch == 2)) {
        if (!ah_open) { ah_open = host_audio_open(ah_rate) || 1; }
        const float* f = (const float*)G2H(buf);
        float pk = 0;
        for (uint32_t i = 0; i < frames * ch; i += 8) { float v = f[i] < 0 ? -f[i] : f[i]; if (v > pk) pk = v; }
        if (pk > ah_peak) ah_peak = pk;
        if (ch == 2) {
            host_audio_write(f, (int)frames);
            ah_samples += frames;
        } else {
            static float scratch[4096 * 2];
            if (frames <= 4096) {
                for (uint32_t i = 0; i < frames; i++) { scratch[2 * i] = f[i]; scratch[2 * i + 1] = f[i]; }
                host_audio_write(scratch, (int)frames);
                ah_samples += frames;
            }
        }
    }
    ah_blocks++;
    if ((ah_blocks & 511) == 0 && host_query_flag("audiodebug"))
        host_log("[ahook] blocks=%u samples=%u peak=%g rate=%d", ah_blocks, ah_samples, (double)ah_peak, ah_rate);
    R(0) = 1;
    R(4) += 8;
}

/* FMixerPlatformXAudio2::GetDefaultDeviceSampleRate (0x4857ab0): the engine asks the Windows device cache for the
   default output device; our HLE endpoint has no cached format, so report 48 kHz. */
static void hook_default_rate(CPU* c)
{
    uint64_t out = R(2);
    if (out >= 0x10000) ST32(out, 48000);
    R(0) = 1;
    R(4) += 8;
}

/* FMixerPlatformXAudio2::OpenAudioStream's device setup (0x4857c30): fill the platform's FAudioPlatformDeviceInfo
   (the object at this+0x20) with the one endpoint the HLE exposes: 2 channels at 48 kHz. */
static void hook_stream_format(CPU* c)
{
    uint64_t out = R(8);
    int32_t rate = (int32_t)(uint32_t)R(2);
    if (rate <= 0) rate = 48000;
    if (out >= 0x10000) {
        memset(G2H(out), 0, 0x48);
        ST32(out + 0x20, 2);
        ST32(out + 0x24, 32);
        ST32(out + 0x28, (uint64_t)rate);
        ST32(out + 0x2c, 1); /* sample format: 1 = float32 (the mixer's 32-bit IEEE float) */
        ST8(out + 0x40, 1);
    }
    R(0) = 1;
    R(4) += 8;
}

void uew_game_hooks(void)
{
    rt_set_hook(0x4857ab0ull, hook_default_rate);
    rt_set_hook(0x4857c30ull, hook_stream_format);
}
