// RN's XHR-based fetch ignores redirect mode. Expo fetch disables native redirects.
import { fetch as expoFetch } from 'expo/fetch';

// Bun augments the global Response/fetch types with textStream/preconnect, absent on native.
export const platformFetch = expoFetch as unknown as typeof fetch;
