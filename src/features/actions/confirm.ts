// Readable-question confirmations with explicit Cancel/confirm verbs (prior-art f.2 "Dialogs").

import { Alert, Platform } from 'react-native';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirm: string;
  cancel?: string;
  destructive?: boolean;
}

export function confirmAction(o: ConfirmOptions): Promise<boolean> {
  if (Platform.OS === 'web') {
    const text = o.message ? `${o.title}\n\n${o.message}` : o.title;
    return Promise.resolve(typeof globalThis.confirm === 'function' ? globalThis.confirm(text) : true);
  }
  return new Promise((resolve) => {
    Alert.alert(
      o.title,
      o.message,
      [
        { text: o.cancel ?? 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: o.confirm, style: o.destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
