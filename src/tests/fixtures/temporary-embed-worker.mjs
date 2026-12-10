const identity = { adapterId: "test", fingerprint: "test" };
let mode;

process.on("message", (message) => {
  if (message.type === "init") {
    mode = message.mode;
    if (mode === "load-error") {
      process.send({
        type: "init-error",
        stage: "loading-runtime",
        error: "The specified module could not be found.",
      });
    } else if (mode === "memory") {
      process.send({
        type: "init-error",
        stage: "loading-runtime",
        error: "The paging file is too small for this operation to complete.",
      });
    } else if (mode === "crash") {
      process.exit(17);
    } else if (mode !== "hang") {
      process.send({ type: "ready", ...identity });
    }
  } else if (message.type === "embed") {
    process.send({
      type: "result",
      ...identity,
      results: message.photos.map(({ id }) => ({ id, vector: [1] })),
    });
  } else if (message.type === "shutdown" && mode !== "hang") {
    setTimeout(() => process.exit(0), 50);
  }
});
