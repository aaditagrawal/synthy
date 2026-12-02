// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'lucide-react-native',
          allowTypeImports: true,
          message: 'Import icons from lucide-react-native/icons/<name> to avoid bundling the full catalog.',
        }],
      }],
    },
  },
]);
