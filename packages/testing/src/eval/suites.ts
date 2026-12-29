// Which scenarios run when, derived from the scenarios themselves. The split is that of the budget
// rule of the proof of concept: what does not measure the model runs with the fake one only.
import {
  s09,
  s10,
  s11,
  s12,
  s13,
  s14,
  s15,
  S12_ENDPOINTS,
  S12_MOMENTS,
} from './runtime-scenarios.ts';
import type { Scenario } from './scenario.ts';
import { SCENARIOS } from './scenarios.ts';

/** The measuring values are those P-04 fixes; there is no default. */
export interface SuiteParameters {
  readonly conversationLength: number;
  readonly sessions: number;
}

export interface Suites {
  readonly fakeOnly: readonly Scenario[];
  readonly fullSet: readonly Scenario[];
  readonly qualitySubset: readonly Scenario[];
  readonly armAOnly: readonly Scenario[];
}

export type SuiteName = keyof Suites;

/** S09–S15, every variant; of S15 the first session stands for the load. */
export function runtimeScenarios({ conversationLength, sessions }: SuiteParameters): Scenario[] {
  const [first] = s15({ sessions });
  return [
    s09({ conversationLength }),
    s10('tool-error'),
    s10('model-errors'),
    s10('final-error'),
    s10('unknown-outcome'),
    s10('model-failure'),
    s11('model-stream'),
    s11('tool-call'),
    ...S12_ENDPOINTS.flatMap((endpoint) => S12_MOMENTS.map((moment) => s12(endpoint, moment))),
    s13('steps'),
    s13('tool-calls'),
    s13('cost'),
    s14(),
    ...(first === undefined ? [] : [first.scenario]),
  ];
}

export function createSuites(parameters: SuiteParameters): Suites {
  const all = [...SCENARIOS, ...runtimeScenarios(parameters)];
  return Object.freeze({
    fakeOnly: all.filter((s) => s.modelTier === 'fake-only'),
    fullSet: all.filter((s) => s.modelTier !== 'fake-only'),
    qualitySubset: all.filter((s) => s.modelTier === 'quality-subset'),
    armAOnly: all.filter((s) => s.appliesTo !== 'all' && s.appliesTo.join() === 'A'),
  });
}

/** What a runner is configured with; a model endpoint is a real one, the fake is the harness's. */
export interface RunTarget {
  readonly modelEndpoint?: string;
}

/** Refuses to start a scenario that only the fake model may serve. */
export function assertCanStart(scenario: Scenario, { modelEndpoint }: RunTarget): void {
  if (modelEndpoint !== undefined && scenario.modelTier === 'fake-only') {
    throw new Error(`${scenario.id} runs with the fake model only; a model endpoint is configured`);
  }
}

export function suiteFor(suites: Suites, name: SuiteName, target: RunTarget): readonly Scenario[] {
  if (name === 'fakeOnly' && target.modelEndpoint !== undefined) {
    throw new Error('The fake-only suite is refused while a model endpoint is configured');
  }
  for (const scenario of suites[name]) assertCanStart(scenario, target);
  return suites[name];
}
