// package/dist/schema-utils-DX7uVwiJ.mjs
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
function roundTo(num, decimals) {
  const factor = 10 ** decimals;
  return Math.round(num * factor) / factor;
}
function isNumberArray(value) {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (typeof item !== "number" || !Number.isFinite(item)) return false;
  return true;
}

// package/dist/error.mjs
var FSRSError = class FSRSError2 extends Error {
  constructor(message = "FSRS Error") {
    super(message);
    this.name = "FSRSError";
    Error.captureStackTrace?.(this, FSRSError2);
  }
};
var FSRSValidationError = class FSRSValidationError2 extends FSRSError {
  constructor(message) {
    super(message);
    this.name = "FSRSValidationError";
    Error.captureStackTrace?.(this, FSRSValidationError2);
  }
};

// node_modules/@open-spaced-repetition/srs-kit/dist/esm/schema-CgTDED3c.js
function isObject(value) {
  return !!value && !Array.isArray(value) && typeof value === "object";
}
function isFiniteNumber(value) {
  return Number.isFinite(value);
}
var emptyRecordPrototype = Object.freeze(/* @__PURE__ */ Object.create(null));
function defineSchema(validate) {
  return {
    "~standard": {
      version: 1,
      vendor: "@open-spaced-repetition/srs-kit",
      validate
    },
    parse(input) {
      const result = validate(input);
      if (result.issues) throw new SRSSchemaError(result.issues);
      return result.value;
    },
    safeParse(input) {
      const result = validate(input);
      if (result.issues) return {
        success: false,
        issues: result.issues
      };
      return {
        success: true,
        data: result.value
      };
    }
  };
}
var SRSSchemaError = class SRSSchemaError2 extends Error {
  issues;
  constructor(issues) {
    super(issues.map((issue) => issue.message).join("\n"));
    this.name = "SRSSchemaError";
    this.issues = issues;
    Error?.captureStackTrace?.(this, SRSSchemaError2);
  }
};
var emptyObjectSchema = defineSchema((value) => {
  if (!isObject(value) || Object.keys(value).length > 0) return { issues: [{ message: "Expected empty object" }] };
  return { value: {} };
});
var numberSchema = defineSchema((value) => isFiniteNumber(value) ? { value } : { issues: [{ message: "Expected finite number" }] });
function isValidDate(value) {
  return value instanceof Date && value.getTime() !== 0 && Number.isFinite(value.getTime());
}
var dateSchema = defineSchema((value) => isValidDate(value) ? { value } : { issues: [{ message: "Expected valid Date" }] });
var desiredRetentionSchema = defineSchema((value) => isFiniteNumber(value) && value > 0 && value < 1 ? { value } : { issues: [{ message: "desiredRetention must be finite and in (0, 1)" }] });
var elapsedDaysSchema = defineSchema((value) => isFiniteNumber(value) && value >= 0 ? { value } : { issues: [{ message: "elapsedDays must be finite and non-negative" }] });
var scheduledDaysSchema = defineSchema((value) => isFiniteNumber(value) && value >= 0 ? { value } : { issues: [{ message: "scheduledDays must be finite and non-negative" }] });
var fractionalDaysConfigSchema = defineSchema((value) => {
  if (!isObject(value)) return { issues: [{ message: "Expected fractional days config" }] };
  const fractionalDays = value.fractionalDays === void 0 ? false : value.fractionalDays;
  if (typeof fractionalDays !== "boolean") return { issues: [{ message: "Expected fractionalDays to be a boolean" }] };
  return { value: { fractionalDays } };
});

// node_modules/@open-spaced-repetition/srs-kit/dist/esm/state-B8lS4k1a.js
var Rating = Object.freeze({
  Manual: 0,
  Again: 1,
  Hard: 2,
  Good: 3,
  Easy: 4
});
var ratings = Object.freeze([
  Rating.Manual,
  Rating.Again,
  Rating.Hard,
  Rating.Good,
  Rating.Easy
]);
var grades = Object.freeze([
  Rating.Again,
  Rating.Hard,
  Rating.Good,
  Rating.Easy
]);
var ratingSchema = defineSchema((value) => value === Rating.Manual || value === Rating.Again || value === Rating.Hard || value === Rating.Good || value === Rating.Easy ? { value } : { issues: [{ message: "Expected rating" }] });
var gradeSchema = defineSchema((value) => value === Rating.Again || value === Rating.Hard || value === Rating.Good || value === Rating.Easy ? { value } : { issues: [{ message: "Expected grade" }] });
var State = Object.freeze({
  New: 0,
  Learning: 1,
  Review: 2,
  Relearning: 3
});
var states = Object.freeze([
  State.New,
  State.Learning,
  State.Review,
  State.Relearning
]);
var stateSchema = defineSchema((value) => value === State.New || value === State.Learning || value === State.Review || value === State.Relearning ? { value } : { issues: [{ message: "Expected state" }] });

// node_modules/@open-spaced-repetition/srs-kit/dist/esm/model/index.js
function defineModel(definition) {
  return definition;
}

// package/dist/models/fsrs-7.mjs
var FSRS7_MODEL_BOUNDS = Object.freeze({
  sMin: 1e-4,
  sMax: 36500,
  stabilityFastMin: 1e-4,
  stabilityFastMax: 36500,
  dMin: 1,
  dMax: 10
});
var { sMin, dMin, dMax } = FSRS7_MODEL_BOUNDS;
var FSRS7ParameterBounds = () => [
  [sMin, 100 / 2],
  [sMin, 100],
  [sMin, 100],
  [sMin, 100],
  [dMin, dMax],
  [1e-3, 4],
  [0.1, 4],
  [0, 4],
  [0, 1.2],
  [0.3, 3],
  [0.01, 1.5],
  [0.1, 1],
  [0, 3.5],
  [0, 1],
  [1, 7],
  [0, 4],
  [0, 2],
  [0.5, 6],
  [1e-3, 1.5],
  [1e-3, 1],
  [0, 5],
  [0, 1],
  [1, 7],
  [0.01, 0.25],
  [0.01, 0.95],
  [0.2, 0.85],
  [0.5, 0.99],
  [0.01, 1],
  [0.1, 1],
  [0, 0.9],
  [0.1, 1.1],
  [0, 1],
  [0, 0.6],
  [0, 0.6]
];
var FSRS7_DEFAULT_WEIGHTS = Object.freeze([
  0.1104,
  2.2395,
  3.9221,
  11.7841,
  6.1686,
  0.6457,
  3.6807,
  1.9795,
  0,
  1.3826,
  0.7024,
  0.5999,
  0.8146,
  0.6398,
  1,
  1.3207,
  0.6707,
  3.8668,
  0.4416,
  0.0934,
  1.8631,
  0.6162,
  1.0869,
  0.1567,
  0.0801,
  0.2421,
  0.9464,
  0.1433,
  0.7145,
  0,
  0.5667,
  0.3734,
  0.5333,
  0.3048
]);
var MIN_T = 1 / 86400;
var LOG_MIN_T = Math.log(MIN_T);
var DR_MIN = 1e-4;
var DR_MAX = 0.9999;
function prepare_fast(w, s) {
  const decay = -clamp(w[23] * Math.pow(s, w[33] - 0.3), 0.01, 0.95);
  return {
    decay,
    scale: (Math.exp(Math.min(Math.log(w[25]) / decay, 60)) - 1) / s
  };
}
function fast_component(t, params) {
  const days = Math.max(t, 0);
  const { decay, scale } = params;
  const base = 1 + scale * days;
  return {
    recall: Math.pow(base, decay),
    derivative: decay * Math.pow(base, decay - 1) * scale
  };
}
function prepare_curve(w, state, bounds) {
  const { sMin: sMin2, sMax, stabilityFastMin, stabilityFastMax, dMin: dMin2, dMax: dMax2 } = bounds;
  const s = clamp(state.stability, sMin2, sMax);
  const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
  const d = clamp(state.difficulty, dMin2, dMax2);
  const fast = prepare_fast(w, sFast);
  const decay = -clamp(w[24], 0.01, 0.95);
  const scale = (Math.pow(w[26], 1 / decay) - 1) * Math.exp((d - 5) * (w[32] - 0.3)) / s;
  const weight1 = w[27] * Math.pow(sFast, -w[29]);
  const weight2 = w[28] * Math.pow(s, w[30]) * Math.exp((d - 5) * (w[31] - 0.5));
  return {
    fast,
    decay,
    scale,
    weight1,
    weight2,
    total: weight1 + weight2
  };
}
function compute_curve(t, params) {
  const { decay, scale, weight1, weight2, total } = params;
  const days = Math.max(t, 0);
  const fast = fast_component(days, params.fast);
  const base = 1 + scale * days;
  const slow = Math.pow(base, decay);
  const derivative = decay * Math.pow(base, decay - 1) * scale;
  return {
    retrievability: (weight1 * fast.recall + weight2 * slow) / total * 0.99998 + 1e-5,
    derivative: (weight1 * fast.derivative + weight2 * derivative) / total * 0.99998,
    fast: fast.recall,
    slow,
    fastWeight: weight1,
    slowWeight: weight2,
    total
  };
}
var FSRS7Algorithm = class {
  weights;
  bounds;
  logSMax;
  constructor(weights, bounds) {
    this.weights = weights;
    this.bounds = bounds;
    if (!Array.isArray(weights) || weights.length !== 34 || !weights.every(Number.isFinite)) throw new FSRSValidationError("FSRS7Algorithm requires exactly 34 finite weights");
    this.logSMax = Math.log(bounds.sMax);
  }
  init_stability(grade) {
    return clamp(this.weights[grade - 1], this.bounds.sMin, this.bounds.sMax);
  }
  init_difficulty(grade) {
    const w = this.weights;
    return w[4] - Math.exp(w[5] * (grade - 1)) + 1;
  }
  /**
  * Retrievability and its elapsed-day derivative, plus the raw trace recalls
  * and the unnormalised weights mixing them.
  */
  curve(t, state) {
    return compute_curve(t, prepare_curve(this.weights, state, this.bounds));
  }
  /** Raw fractional days for retention in (0,1); rates >= 0.9999 yield zero. */
  next_interval(state, desiredRetention) {
    const { sMin: sMin2, sMax, stabilityFastMin, stabilityFastMax } = this.bounds;
    if (!Number.isFinite(desiredRetention) || desiredRetention <= 0 || desiredRetention >= 1) throw new FSRSValidationError("Desired retention rate should be in the range (0,1)");
    const target = clamp(desiredRetention, DR_MIN, DR_MAX);
    if (target >= 0.9999) return 0;
    const s = clamp(state.stability, sMin2, sMax);
    const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
    const maxStability = Math.max(s, sFast);
    const params = prepare_curve(this.weights, state, this.bounds);
    let logT = Math.log(maxStability);
    for (let i = 0; i < 7; i++) {
      logT = clamp(logT, LOG_MIN_T, this.logSMax);
      const t = clamp(Math.exp(logT), MIN_T, sMax);
      const { retrievability, derivative } = compute_curve(t, params);
      logT -= clamp((retrievability - target) / Math.min(derivative * t, -1e-12), -4, 4);
      if (!Number.isFinite(logT)) break;
    }
    const interval = clamp(Math.exp(logT), 0, sMax);
    if (Math.abs(compute_curve(interval, params).retrievability - target) <= 1e-3) return interval;
    let low = 0;
    let high = Math.min(Math.max(maxStability, 1), sMax);
    while (compute_curve(high, params).retrievability > target && high < sMax) high = Math.min(high * 2, sMax);
    for (let i = 0; i < 50; i++) {
      const mid = (low + high) / 2;
      if (compute_curve(mid, params).retrievability > target) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  }
  next_stability(s, d, r, grade, start) {
    const w = this.weights;
    const fail = w[start + 3] * (Math.pow(s + 1, w[start + 4]) - 1) * Math.exp((1 - r) * w[start + 5]);
    const pls = Math.min(s, fail);
    if (grade === Rating.Again) return pls;
    const hardPenalty = grade === Rating.Hard ? w[start + 6] : 1;
    const easyBonus = grade === Rating.Easy ? w[start + 7] : 1;
    const increase = Math.exp(w[start] - 1.5) * (11 - d) * Math.pow(s, -w[start + 1]) * (Math.exp((1 - r) * w[start + 2]) - 1) * hardPenalty * easyBonus + 1;
    return Math.max(pls, s * increase);
  }
  next_state(memoryState, elapsedDays, rating, retrievability) {
    const { sMin: sMin2, sMax, stabilityFastMin, stabilityFastMax, dMin: dMin2, dMax: dMax2 } = this.bounds;
    if (!Number.isSafeInteger(rating) || rating < Rating.Manual || rating > Rating.Easy) throw new FSRSValidationError(`Invalid grade "${rating}"`);
    const state = memoryState === null ? {
      stability: 0,
      stabilityFast: 0,
      difficulty: 0
    } : memoryState;
    if (rating === Rating.Manual) return {
      stability: state.stability,
      stabilityFast: state.stabilityFast,
      difficulty: state.difficulty
    };
    const grade = rating;
    if (state.stability === 0 && state.stabilityFast === 0 && state.difficulty === 0) {
      const stability2 = this.init_stability(grade);
      return {
        stability: clamp(roundTo(stability2, 8), sMin2, sMax),
        stabilityFast: clamp(roundTo(stability2 * 0.8, 8), stabilityFastMin, stabilityFastMax),
        difficulty: clamp(roundTo(this.init_difficulty(grade), 8), dMin2, dMax2)
      };
    }
    if (state.stability <= 0 || state.stabilityFast <= 0) throw new FSRSValidationError("Invalid FSRS7 memory state: both stabilities must be positive");
    if (retrievability !== void 0 && (!Number.isFinite(retrievability) || retrievability <= 0 || retrievability >= 1)) throw new FSRSValidationError("Retrievability should be in the range (0,1)");
    const s = clamp(state.stability, sMin2, sMax);
    const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
    const d = clamp(state.difficulty, dMin2, dMax2);
    const r = retrievability ?? compute_curve(elapsedDays, prepare_curve(this.weights, state, this.bounds)).retrievability;
    const stability = this.next_stability(s, d, r, grade, 7);
    let stabilityFast = this.next_stability(sFast, d, fast_component(elapsedDays, prepare_fast(this.weights, sFast)).recall, grade, 15);
    if (grade === Rating.Again) stabilityFast = Math.min(stabilityFast, stability * 0.8);
    let deltaD = -this.weights[6] * (grade - 3);
    if (grade === Rating.Again) deltaD *= r + 0.1;
    const difficulty = 0.01 * this.init_difficulty(Rating.Easy) + 0.99 * (d + (10 - d) * deltaD / 9);
    return {
      stability: clamp(roundTo(stability, 8), sMin2, sMax),
      stabilityFast: clamp(roundTo(stabilityFast, 8), stabilityFastMin, stabilityFastMax),
      difficulty: clamp(roundTo(difficulty, 8), dMin2, dMax2)
    };
  }
};
function clipFSRS7Parameters(parameters) {
  const clipped = Array.from(parameters);
  if (clipped.length < FSRS7_DEFAULT_WEIGHTS.length) return clipped;
  for (const [index, [min, max]] of FSRS7ParameterBounds().entries()) {
    const low = index > 0 && index < 4 ? Math.max(min, clipped[index - 1]) : index === 26 ? Math.max(min, clipped[25]) : min;
    clipped[index] = clamp(Number.isFinite(clipped[index]) ? clipped[index] : low, low, max);
  }
  return clipped;
}
function checkFSRS7Parameters(parameters) {
  if (parameters.length !== FSRS7_DEFAULT_WEIGHTS.length || !clipFSRS7Parameters(parameters).every((value, index) => value === parameters[index])) throw new FSRSValidationError("Expected FSRS7 weights within model bounds.");
  return parameters;
}
function migrateFSRS7Parameters(parameters) {
  if (!parameters || parameters.length === 0) return [...FSRS7_DEFAULT_WEIGHTS];
  if (parameters.length !== FSRS7_DEFAULT_WEIGHTS.length) throw new FSRSValidationError(`Invalid parameters length "${parameters.length}", expected 34. FSRS-7 requires its own weights; replay review history to migrate memory states.`);
  return Array.from(parameters);
}
var decaySchema = defineSchema((value) => {
  if (isFiniteNumber(value) && value >= 0.01 && value <= 0.95) return { value };
  return { issues: [{ message: "Expected finite decay in the range [0.01, 0.95]" }] };
});
var fsrs7ConfigSchema = defineSchema((value) => {
  if (isObject(value) && isNumberArray(value.weights) && value.weights.length === FSRS7_DEFAULT_WEIGHTS.length) return { value: { weights: value.weights } };
  return { issues: [{ message: `Expected FSRS7 config with exactly ${FSRS7_DEFAULT_WEIGHTS.length} finite weights` }] };
});
var FSRS7MemoryStateSchema = defineSchema((value) => {
  if (isObject(value) && isFiniteNumber(value.stability) && isFiniteNumber(value.stabilityFast) && isFiniteNumber(value.difficulty)) return { value: {
    stability: value.stability,
    stabilityFast: value.stabilityFast,
    difficulty: value.difficulty
  } };
  return { issues: [{ message: "Expected FSRS7 memory state with finite stability, stabilityFast and difficulty" }] };
});
function createFSRS7Model(config) {
  const bounds = FSRS7_MODEL_BOUNDS;
  const algorithm = new FSRS7Algorithm(config.weights, bounds);
  return {
    config,
    bounds,
    algorithm,
    step: ({ memoryState, elapsedDays, rating, retrievability }) => algorithm.next_state(memoryState, elapsedDays, rating, retrievability),
    nextInterval: (state, desiredRetention) => algorithm.next_interval(state, desiredRetention),
    forgettingCurve: (state, elapsedDays) => algorithm.curve(elapsedDays, state).retrievability,
    forward({ history, initialState }) {
      const states2 = [];
      let state = initialState ?? null;
      for (const { rating, deltaT } of history) {
        state = algorithm.next_state(state, deltaT, rating);
        states2.push(state);
      }
      return states2;
    }
  };
}
var FSRS7Model = defineModel({
  name: "fsrs-7",
  schema: {
    config: fsrs7ConfigSchema,
    memoryState: FSRS7MemoryStateSchema
  },
  defaultValue: { memoryState() {
    return {
      stability: 0,
      stabilityFast: 0,
      difficulty: 0
    };
  } },
  create({ config, migrate = true, clip = true, check = true, bypass = false }) {
    if (bypass) return createFSRS7Model(config);
    let weights = migrate ? migrateFSRS7Parameters(config.weights) : config.weights;
    if (clip && Array.isArray(weights)) weights = clipFSRS7Parameters(weights);
    if (check) checkFSRS7Parameters(weights);
    return createFSRS7Model(Object.freeze(fsrs7ConfigSchema.parse({ weights })));
  }
});
export {
  FSRS7Algorithm,
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_MODEL_BOUNDS,
  checkFSRS7Parameters
};
