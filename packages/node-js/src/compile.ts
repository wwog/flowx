const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor

export function compile(code: string) {
  return new AsyncFunction('ctx', '"use strict";\n' + code)
}
