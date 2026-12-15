const { schedule, stop } = require("../config/cron");
const { processSlaQueue } = require("../services/escalationService");

const JOB_NAME = "complaint-sla-escalation";

function startEscalationJob() {
  return schedule(JOB_NAME, "*/5 * * * *", processSlaQueue, { runOnStart: true });
}

function stopEscalationJob() {
  return stop(JOB_NAME);
}

module.exports = { startEscalationJob, stopEscalationJob };
