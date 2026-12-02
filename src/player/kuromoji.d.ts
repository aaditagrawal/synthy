declare module 'kuromoji/src/dict/DynamicDictionaries' {
  export default class DynamicDictionaries {
    loadTrie(base: Int32Array, check: Int32Array): this;
    loadTokenInfoDictionaries(tokens: Uint8Array, pos: Uint8Array, map: Uint8Array): this;
    loadConnectionCosts(costs: Int16Array): this;
    loadUnknownDictionaries(tokens: Uint8Array, pos: Uint8Array, map: Uint8Array, chars: Uint8Array, compat: Uint32Array, invoke: Uint8Array): this;
  }
}
declare module 'kuromoji/src/Tokenizer' {
  import DynamicDictionaries from 'kuromoji/src/dict/DynamicDictionaries';
  export interface JapaneseToken { surface_form: string; reading?: string; pronunciation?: string; pos?: string }
  export default class Tokenizer {
    constructor(dictionary: DynamicDictionaries);
    tokenize(text: string): JapaneseToken[];
  }
}
