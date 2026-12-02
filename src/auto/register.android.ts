import { AppRegistry } from 'react-native';
import type { CarRequest } from './task';

AppRegistry.registerHeadlessTask('BeatlyAndroidAuto', () => (request: CarRequest) =>
  import('./task').then(({ handleCarRequest }) => handleCarRequest(request)),
);
