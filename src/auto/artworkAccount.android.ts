import { requireOptionalNativeModule } from 'expo';

interface AudioBridge {
  setAutoArtworkAccount?(accountId: string | null): void;
}

export function setCarArtworkAccount(accountId: string | null): void {
  // Older development clients may have the stock ExpoAudio module.
  requireOptionalNativeModule<AudioBridge>('ExpoAudio')?.setAutoArtworkAccount?.(accountId);
}
