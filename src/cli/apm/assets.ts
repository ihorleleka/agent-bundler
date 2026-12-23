/** The APM release this package downloads, and the oldest one it accepts from PATH. */
export const APM_VERSION = '1.0.0';
export const APM_MIN = '1.0.0';
export const APM_RELEASE_BASE_URL = 'https://github.com/microsoft/apm/releases/download';
export const APM_INSTALL_URL = 'https://github.com/microsoft/apm#install';

export interface ApmAsset { file: string; sha256: string; dir: string; exe: string }

// SHA-256 of the v1.0.0 release assets.
const SHA256: Record<string, string> = {
  'darwin-arm64': '0affcf7bef171c4725374c6b02b4f48d66a9a5b247c6b8b4b5a2ab605b52671f',
  'darwin-x86_64': 'ab8f94cfb8bb30821a4d2e06ef2fa9eb9ce13734cf39a323b753855970b5ad2f',
  'linux-arm64': 'c479ba3047cee416cae30689239d6ea4ed38d5eada3a7bf71da2d76b44d7c25b',
  'linux-x86_64': '19e4091189cbd644d55b9371a9b5f6b55a627b974d7ca3c59d1176e979e7a50d',
  'windows-x86_64': '8b25105ca4b6b910e86b3d2a55e111617efebba69c057d84c709ce9213fc3eab',
};

const OS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'darwin', linux: 'linux', win32: 'windows' };
const ARCH: Record<string, string> = { arm64: 'arm64', x64: 'x86_64' };

/** The release asset for a platform, or undefined when APM ships none (e.g. Windows arm64). */
export function assetFor(platform: NodeJS.Platform, arch: string): ApmAsset | undefined {
  const os = OS[platform];
  const a = Object.hasOwn(ARCH, arch) ? ARCH[arch] : undefined;
  if (!os || !a) return undefined;
  const plat = `${os}-${a}`;
  if (!Object.hasOwn(SHA256, plat)) return undefined;
  return {
    file: `apm-${plat}${os === 'windows' ? '.zip' : '.tar.gz'}`,
    sha256: SHA256[plat],
    dir: `apm-${plat}`,
    exe: os === 'windows' ? 'apm.exe' : 'apm',
  };
}

/** Compares dotted numeric versions: negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
