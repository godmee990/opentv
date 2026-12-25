import { api } from '../api/client';
import type { WorkflowActionContext } from './workflowActions';

export async function reconnectJobs({ store, signal, updateJob, refreshRemoteCanvas }: WorkflowActionContext, projectId: string) {
  const get = store.getState;
  if (signal.aborted || get().activeProjectId !== projectId) return;
  const previous = new Set(get().jobs.filter(job => job.projectId === projectId));
  const jobs = await api.listJobs(projectId);
  if (signal.aborted || get().activeProjectId !== projectId) return;
  const ids = new Set(jobs.map(job => job.id));
  store.setState(current => ({ jobs: current.jobs.filter(job => !previous.has(job) || ids.has(job.id)) }));
  for (const job of jobs.reverse()) updateJob(job);
  const canvas = get().getActiveCanvas();
  if (canvas?.nodes.some(node => (node.type === 'script' || node.type === 'director') &&
    (node.data.status === 'running' || node.data.status === 'queued'))) {
    refreshRemoteCanvas(projectId, canvas.id);
  }
}
