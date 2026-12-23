// Names of the browser that the types of better-auth and better-call use and @types/node lacks.
type HeadersInit = NonNullable<ConstructorParameters<typeof Headers>[0]>;
type BufferSource = ArrayBufferView | ArrayBuffer;
type JsonWebKey = import('node:crypto').webcrypto.JsonWebKey;
