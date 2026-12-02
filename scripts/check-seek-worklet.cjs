// Executes the shipped Worklets transform in an isolated UI-like JS global. A plain bun test
// of the source cannot catch missing captures in serialized default parameter initializers.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('@babel/core');

const source = readFileSync(`${__dirname}/../src/ui/seekModel.ts`, 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const transformed = transformSync(`${source}\nglobalThis.scrubWorklet = shouldEmitScrubLabel;`, {
  filename: `${__dirname}/../src/ui/seekModel.ts`, configFile: false, babelrc: false,
  presets: ['@babel/preset-typescript'], plugins: [['react-native-worklets/plugin', { disableSourceMaps: true }]],
}).code;
const moduleGlobal = { __DEV__: false };
moduleGlobal.global = moduleGlobal;
vm.runInNewContext(transformed, moduleGlobal);
const rehydrate = fn => {
  const compiled = vm.runInNewContext(`(${fn.__initData.code})`);
  const restore = value => typeof value === 'function' && value.__initData ? rehydrate(value) : value;
  const closure = Array.isArray(fn.__closure) ? fn.__closure.map(restore)
    : Object.fromEntries(Object.entries(fn.__closure ?? {}).map(([key, value]) => [key, restore(value)]));
  return (...args) => compiled.call({ __closure: closure }, ...args);
};
const fn = rehydrate(moduleGlobal.scrubWorklet);
assert.equal(fn(12, 2, 150, 0), true);
assert.equal(fn(12, 2, 50, 0), false);
assert.equal(fn(12, 2, 50, 0, 40), true);
console.log('Serialized seek worklet: default interval, explicit interval and captured helper pass.');
