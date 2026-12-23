// Domain events: publishing one in the transaction of its change, and declaring who acts on it.
// What runs the consumers is the entry `@aibos/events/worker`, for the composition root alone.
export { defineConsumer, type Consumer, type ConsumerDefinition } from './consumer.ts';
export { EventPublishError, EventTooLargeError, publishEvent } from './publish.ts';
