'use strict';

/*
 * Android: крошечный загрузчик модулей в духе CommonJS. Им подключаются общие с версией
 * для компьютера файлы из src/main (yandex-api.js, net-errors.js, shared.js, diagnostics.js):
 * сборщик (scripts/build-android.js) оборачивает каждый в __yrmDefine('имя', function (module, exports, require) {…}).
 */
(function () {
  const defs = Object.create(null);
  const cache = Object.create(null);
  const norm = (name) => String(name).replace(/^\.\//, '').replace(/\.js$/, '');

  window.__yrmDefine = (name, factory) => {
    defs[norm(name)] = factory;
  };

  window.__yrmRequire = function require(name) {
    const key = norm(name);
    if (cache[key]) return cache[key].exports;
    const factory = defs[key];
    if (!factory) throw new Error(`Модуль не найден: ${name}`);
    const module = { exports: {} };
    cache[key] = module;
    factory(module, module.exports, require);
    return module.exports;
  };
})();
