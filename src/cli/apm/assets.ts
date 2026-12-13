/** The APM release this package downloads, and the oldest one it accepts from PATH. */
export const APM_VERSION = '0.39.4';
export const APM_MIN = '0.39.4';
export const APM_RELEASE_BASE_URL = 'https://github.com/microsoft/apm/releases/download';
export const APM_INSTALL_URL = 'https://github.com/microsoft/apm#install';

export interface ApmAsset { file: string; sha256: string; dir: string; exe: string }

// SHA-256 of the v0.39.4 release assets.
const SHA256: Record<string, string> = {
  'darwin-arm64': '32a2350052331b55f1c12f8dc9c847550c7e54922a3fbfc0e77536b5e4ddb357',
  'darwin-x86_64': '9eb0aaeba050aefb101be49540504006dbd8501e59de6e19c4280c7183b6b3e1',
  'linux-arm64': '16e388d8c9da852e8f0f896009e784f6775bd6eaf709ce54e510f6d10725ab9b',
  'linux-x86_64': 'ecc3662ded71e3edf4ce667433139fded71f00c1a6a29f57e074001d8b3f4948',
  'windows-x86_64': '9537cce19943df82a12e1fcb7e0bb7f1647ca24be16d607b2c14fcd09cb69448',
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
