const cron = require("node-cron");

const jobs = new Map();

function schedule(name, expression, handler, options = {}) {
  const existing = jobs.get(name);
  if (existing) return existing.task;
  if (typeof handler !== "function") throw new TypeError("Cron handler must be a function");

  const { runOnStart = false, ...cronOptions } = options;
  const state = { task: null, running: null };
  const run = async () => {
    if (state.running) return state.running;
    state.running = Promise.resolve()
      .then(handler)
      .catch(error => {
        console.error(`Scheduled job "${name}" failed:`, error.name || "Error");
      })
      .finally(() => {
        state.running = null;
      });
    return state.running;
  };

  state.task = cron.schedule(expression, run, {
    timezone: "UTC",
    noOverlap: true,
    ...cronOptions
  });
  jobs.set(name, state);
  if (runOnStart) void run();
  return state.task;
}

async function stop(name) {
  const job = jobs.get(name);
  if (!job) return;
  job.task.stop();
  job.task.destroy();
  if (job.running) await job.running;
  jobs.delete(name);
}

async function stopAll() {
  const activeJobs = [...jobs.values()];
  for (const job of activeJobs) {
    job.task.stop();
    job.task.destroy();
  }
  await Promise.all(activeJobs.map(job => job.running).filter(Boolean));
  jobs.clear();
}

module.exports = { schedule, stop, stopAll };