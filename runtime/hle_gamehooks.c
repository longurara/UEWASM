/* Game-specific hooks for PUKEY_GODDESS_SHOT_TRICK (Unreal Engine 5.8 AudioMixerXAudio2).

   UE 5.8's FMixerPlatformXAudio2 asks the Windows device cache for the default output device's format before it
   opens its XAudio2 stream. The HLE MMDevice API enumerates one endpoint, but the device-cache bookkeeping this
   engine version expects is not populated, so both probes come back empty and OpenAudioStream fails (the mixer then
   stays on the null renderer). These two small replacements answer the probes from our endpoint's fixed format
   (stereo float32 at 48 kHz); with them the engine creates its mastering/source voices and plays its full mix
   through the XAudio2 HLE in hle_xaudio.c. */
#include "host.h"

void rt_set_hook(uint64_t addr, GuestFn fn);

/* 0x4857ab0: queries the default device's sample rate into *out (R2); returns whether a device was found. */
static void hook_default_rate(CPU* c)
{
    uint64_t out = R(2);
    if (out >= 0x10000) ST32(out, 48000);
    R(0) = 1;
    R(4) += 8;
}

/* 0x4857c30: fills the platform's FAudioPlatformDeviceInfo (R8 = this+0x20) for the stream being opened.
   Fields: +0x20 channels, +0x24 bits per sample, +0x28 sample rate, +0x2c sample format (1 = float32),
   +0x40 flag. R2 is the requested rate, or -1 for the device's default. */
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
        ST32(out + 0x2c, 1);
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
