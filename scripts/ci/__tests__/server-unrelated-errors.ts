// Loaded beside the server with --import: fails something that has nothing to do with it, on demand.
process.on('SIGUSR2', () => {
  void Promise.reject(new Error('unrelated rejection'));
});
process.on('SIGHUP', () => {
  setImmediate(() => {
    throw new Error('unrelated exception');
  });
});
