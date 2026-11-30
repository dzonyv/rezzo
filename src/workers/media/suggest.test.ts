import { describe, expect, it } from 'vitest';
import { devicesIn } from './suggest.ts';

describe("llama-server's devices", () => {
  it('are read from --list-devices', () => {
    const output = [
      'load_backend: loaded Vulkan backend from ggml-vulkan.dll',
      'Available devices:',
      '  Vulkan0: NVIDIA GeForce GTX 1660 (6180 MiB, 5404 MiB free)',
      '  Vulkan1: Intel(R) UHD Graphics 630 (16243 MiB, 16243 MiB free)\r',
      '',
    ].join('\n');
    expect(devicesIn(output)).toEqual(['Vulkan0: NVIDIA GeForce GTX 1660 (6180 MiB, 5404 MiB free)', 'Vulkan1: Intel(R) UHD Graphics 630 (16243 MiB, 16243 MiB free)']);
  });

  it('are none in the CPU build, or when it says nothing', () => {
    expect(devicesIn('Available devices:\n  (none)\n')).toEqual([]);
    expect(devicesIn('')).toEqual([]);
  });
});
