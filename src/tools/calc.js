// A small, safe calculator (a recursive-descent parser, never eval/Function) and unit conversion.

const FUNCS = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan, ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2,
  exp: Math.exp, round: Math.round, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max,
};
const CONSTS = { pi: Math.PI, "π": Math.PI, e: Math.E, tau: 2 * Math.PI };

export class CalcError extends Error {}

function tokenize(src) {
  const s = String(src)
    .replace(/(\d),(?=\d{3}\b)/g, "$1") // 1,000 -> 1000
    .replace(/[×x](?=\s*[\d(.])/g, (m, i, all) => (/[\d)\s]$/.test(all.slice(0, i)) ? "*" : m))
    .replace(/÷/g, "/").replace(/−/g, "-").replace(/\*\*/g, "^")
    .replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*/gi, "($1/100)*")
    .replace(/\bmod\b/gi, "#");
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = s.slice(i).match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i);
    if (num) { toks.push({ t: "num", v: parseFloat(num[0]) }); i += num[0].length; continue; }
    const id = s.slice(i).match(/^([a-zπ][a-z0-9]*)/i);
    if (id) { toks.push({ t: "id", v: id[1].toLowerCase() }); i += id[1].length; continue; }
    if ("+-*/^()!%,#".includes(c)) { toks.push({ t: "op", v: c }); i++; continue; }
    throw new CalcError(`I can't read "${c}" in that expression.`);
  }
  if (toks.length > 200) throw new CalcError("That expression is too long.");
  return toks;
}

function factorial(n) {
  if (!Number.isInteger(n) || n < 0 || n > 170) throw new CalcError("Factorials work for whole numbers 0 to 170.");
  let r = 1;
  for (let k = 2; k <= n; k++) r *= k;
  return r;
}

export function evaluate(src) {
  if (String(src).length > 300) throw new CalcError("That expression is too long.");
  const toks = tokenize(src);
  let p = 0;
  let depth = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek()?.t === "op" && peek().v === v;
  const eat = (v) => {
    if (!isOp(v)) throw new CalcError(`Expected "${v}".`);
    p++;
  };
  function expr() {
    if (++depth > 60) throw new CalcError("Too many nested parts.");
    let v = term();
    while (isOp("+") || isOp("-")) {
      const op = toks[p++].v;
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    depth--;
    return v;
  }
  function startsPrimary() {
    const t = peek();
    return t && (t.t === "num" || t.t === "id" || (t.t === "op" && t.v === "("));
  }
  function term() {
    let v = unary();
    for (;;) {
      if (isOp("*") || isOp("/") || isOp("#")) {
        const op = toks[p++].v;
        const r = unary();
        if (op === "*") v *= r;
        else if (op === "/") { if (r === 0) throw new CalcError("Can't divide by zero."); v /= r; }
        else v = ((v % r) + r) % r;
      } else if (startsPrimary()) {
        v *= unary(); // implicit multiplication: 2pi, 3(4+1)
      } else break;
    }
    return v;
  }
  function unary() {
    if (isOp("-")) { p++; return -unary(); }
    if (isOp("+")) { p++; return unary(); }
    return power();
  }
  function power() {
    const b = postfix();
    if (isOp("^")) { p++; return Math.pow(b, unary()); }
    return b;
  }
  function postfix() {
    let v = primary();
    for (;;) {
      if (isOp("!")) { p++; v = factorial(v); }
      else if (isOp("%")) { p++; v /= 100; }
      else break;
    }
    return v;
  }
  function primary() {
    const t = peek();
    if (!t) throw new CalcError("The expression ends too early.");
    if (t.t === "num") { p++; return t.v; }
    if (t.t === "op" && t.v === "(") { p++; const v = expr(); eat(")"); return v; }
    if (t.t === "id") {
      p++;
      if (Object.hasOwn(FUNCS, t.v)) {
        eat("(");
        const args = [expr()];
        while (isOp(",")) { p++; args.push(expr()); }
        eat(")");
        return FUNCS[t.v](...args);
      }
      if (Object.hasOwn(CONSTS, t.v)) return CONSTS[t.v];
      throw new CalcError(`I don't know "${t.v}".`);
    }
    throw new CalcError(`Unexpected "${t.v}".`);
  }
  const v = expr();
  if (p !== toks.length) throw new CalcError(`Unexpected "${toks[p].v}".`);
  if (!Number.isFinite(v)) throw new CalcError("The result isn't a finite number.");
  return v;
}

export function formatNumber(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e21) return v.toLocaleString("en-US");
  const r = Number(v.toPrecision(12));
  return Math.abs(r) >= 1e15 || (Math.abs(r) < 1e-6 && r !== 0) ? r.toExponential(6) : r.toLocaleString("en-US", { maximumFractionDigits: 10 });
}

export async function calculate({ expression = "" } = {}) {
  try {
    const v = evaluate(expression);
    return { text: `${String(expression).trim()} = ${formatNumber(v)} (exact calculator result; trust this over mental math)`, sources: [], exact: true };
  } catch (e) {
    if (e instanceof CalcError) return { text: `Calculator error: ${e.message}`, sources: [] };
    throw e;
  }
}

// ---------- units ----------
const U = {};
function def(kind, factor, ...names) { for (const n of names) U[n] = { kind, factor }; }
def("length", 0.001, "mm", "millimeter", "millimeters", "millimetre");
def("length", 0.01, "cm", "centimeter", "centimeters", "centimetre");
def("length", 1, "m", "meter", "meters", "metre", "metres");
def("length", 1000, "km", "kilometer", "kilometers", "kilometre", "kilometres");
def("length", 0.0254, "in", "inch", "inches", "\"");
def("length", 0.3048, "ft", "foot", "feet", "'");
def("length", 0.9144, "yd", "yard", "yards");
def("length", 1609.344, "mi", "mile", "miles");
def("length", 1852, "nmi", "nautical mile", "nautical miles");
def("mass", 1e-6, "mg", "milligram", "milligrams");
def("mass", 0.001, "g", "gram", "grams");
def("mass", 1, "kg", "kilo", "kilos", "kilogram", "kilograms");
def("mass", 0.45359237, "lb", "lbs", "pound", "pounds");
def("mass", 0.028349523125, "oz", "ounce", "ounces");
def("mass", 6.35029318, "st", "stone", "stones");
def("mass", 907.18474, "ton", "tons", "short ton");
def("mass", 1000, "t", "tonne", "tonnes", "metric ton");
def("volume", 0.001, "ml", "milliliter", "milliliters", "millilitre");
def("volume", 1, "l", "liter", "liters", "litre", "litres");
def("volume", 3.785411784, "gal", "gallon", "gallons");
def("volume", 0.946352946, "qt", "quart", "quarts");
def("volume", 0.473176473, "pt", "pint", "pints");
def("volume", 0.2365882365, "cup", "cups");
def("volume", 0.0295735295625, "floz", "fl oz", "fluid ounce", "fluid ounces");
def("volume", 0.01478676478125, "tbsp", "tablespoon", "tablespoons");
def("volume", 0.00492892159375, "tsp", "teaspoon", "teaspoons");
def("speed", 1, "m/s", "mps");
def("speed", 1000 / 3600, "km/h", "kph", "kmh", "kmph");
def("speed", 0.44704, "mph", "miles per hour");
def("speed", 1852 / 3600, "kn", "knot", "knots");
def("time", 1, "s", "sec", "secs", "second", "seconds");
def("time", 60, "min", "mins", "minute", "minutes");
def("time", 3600, "h", "hr", "hrs", "hour", "hours");
def("time", 86400, "d", "day", "days");
def("time", 604800, "wk", "week", "weeks");
def("time", 31557600, "yr", "year", "years");
def("data", 1, "b", "byte", "bytes");
def("data", 1e3, "kb", "kilobyte", "kilobytes");
def("data", 1e6, "mb", "megabyte", "megabytes");
def("data", 1e9, "gb", "gigabyte", "gigabytes");
def("data", 1e12, "tb", "terabyte", "terabytes");
def("data", 1024, "kib");
def("data", 1024 ** 2, "mib");
def("data", 1024 ** 3, "gib");
def("area", 1, "m2", "sq m", "square meter", "square meters");
def("area", 1e6, "km2", "sq km", "square kilometer", "square kilometers");
def("area", 0.09290304, "ft2", "sq ft", "square foot", "square feet");
def("area", 4046.8564224, "acre", "acres");
def("area", 1e4, "ha", "hectare", "hectares");
def("area", 2589988.110336, "mi2", "sq mi", "square mile", "square miles");
const TEMP = { c: "C", celsius: "C", "°c": "C", f: "F", fahrenheit: "F", "°f": "F", k: "K", kelvin: "K" };

function unit(name) {
  const k = String(name || "").trim().toLowerCase().replace(/\.$/, "");
  if (TEMP[k]) return { kind: "temp", t: TEMP[k] };
  return U[k] || U[k.replace(/s$/, "")] || null;
}

export function convertUnits(value, from, to) {
  const v = Number(value);
  if (!Number.isFinite(v)) throw new CalcError("The value isn't a number.");
  const a = unit(from);
  const b = unit(to);
  if (!a) throw new CalcError(`I don't know the unit "${from}".`);
  if (!b) throw new CalcError(`I don't know the unit "${to}".`);
  if (a.kind !== b.kind) throw new CalcError(`Can't convert ${a.kind} to ${b.kind}.`);
  if (a.kind === "temp") {
    const c = a.t === "C" ? v : a.t === "F" ? (v - 32) * 5 / 9 : v - 273.15;
    return b.t === "C" ? c : b.t === "F" ? c * 9 / 5 + 32 : c + 273.15;
  }
  return (v * a.factor) / b.factor;
}

export async function convert({ value, from, to } = {}) {
  try {
    const r = convertUnits(value, from, to);
    return { text: `${value} ${from} = ${formatNumber(r)} ${to} (exact conversion)`, sources: [], exact: true };
  } catch (e) {
    if (e instanceof CalcError) return { text: `Conversion error: ${e.message}`, sources: [] };
    throw e;
  }
}
