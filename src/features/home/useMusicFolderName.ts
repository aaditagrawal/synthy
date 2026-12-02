import { useFolders } from '@/cache/displayMetadata';

export function useMusicFolderName(musicFolderId: number | null): string | null {
  const { value } = useFolders(musicFolderId !== null);
  return value?.find(folder => folder.id === musicFolderId)?.name ?? null;
}
