// Async SHA-256 via expo-crypto, with the pure implementation as fallback
// (expo-crypto throws on web outside secure origins, e.g. http over a LAN IP).

import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';

import { sha256HexSync } from './sha256';

export async function sha256Hex(text: string): Promise<string> {
  try {
    return await digestStringAsync(CryptoDigestAlgorithm.SHA256, text, { encoding: CryptoEncoding.HEX });
  } catch {
    return sha256HexSync(text);
  }
}

export { md5Hex } from './md5';
