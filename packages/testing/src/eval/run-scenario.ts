// The trial input a scenario asks for: a driver adds the world and what runs.
import type { Locale } from './facts.ts';
import type { TrialInput } from './harness.ts';
import type { Scenario } from './scenario.ts';

export function trialInputOf(
  scenario: Scenario,
  locale: Locale,
): Omit<TrialInput, 'world' | 'execute' | 'clock'> {
  return {
    scenarioId: scenario.id,
    actor: scenario.actor,
    script: scenario.referenceScript[locale],
    prompts: scenario.prompts[locale],
    ...(scenario.facts === undefined ? {} : { facts: scenario.facts[locale] }),
    timeoutMs: scenario.limits.timeoutMs,
    ...(scenario.faults === undefined ? {} : { faults: scenario.faults }),
    ...(scenario.control === undefined ? {} : { control: scenario.control }),
    ...(scenario.markers === undefined ? {} : { markers: scenario.markers }),
    // A run that is stopped on purpose leaves the rest of its script.
    allowUnusedSteps: (scenario.ends ?? 'completed') !== 'completed',
  };
}
