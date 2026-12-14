'use strict';
const crypto = require('crypto');
const config = require('./config');
const { safeUnlink } = require('./upload');

const jobs = new Map();

function createJob() {
  const job = {
    id: crypto.randomUUID(), status: 'queued', stage: 'Queued', createdAt: Date.now(),
    finishedAt: null, error: null, resultPath: null, resultMime: null, abort: new AbortController()
  };
  jobs.set(job.id, job);
  return job;
}
const getJob = id => jobs.get(id) || null;
const activeCount = () => [...jobs.values()].filter(j => j.status === 'queued' || j.status === 'processing').length;

async function removeJob(id) {
  const j = jobs.get(id);
  if (!j) return;
  jobs.delete(id);
  j.abort.abort();
  await safeUnlink(j.resultPath); // converted audio never outlives its job
}

// Expire finished jobs (and their audio files) after JOB_TTL_SECONDS.
setInterval(() => {
  const now = Date.now();
  for (const j of jobs.values()) {
    const ref = j.finishedAt || j.createdAt;
    if (now - ref > config.jobTtlSeconds * 1000) removeJob(j.id);
  }
}, 30_000).unref();

module.exports = { createJob, getJob, removeJob, activeCount };
