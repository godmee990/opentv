import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useAppStore } from '@/store/useAppStore';

export type PromptTask = {
  action: 'generating' | 'translating' | 'expanding' | 'rendering';
  start: number;
  end?: number;
  error?: string;
  cancelled?: boolean;
};
const tasks = create<Record<string, PromptTask>>(() => ({}));

export function taskKey(id: string) {
  const { activeProjectId, activeCanvasId } = useAppStore.getState();
  return [activeProjectId, activeCanvasId, id].join('/');
}

export function usePromptTask(id?: string) {
  const project = useAppStore(s => s.activeProjectId);
  const canvas = useAppStore(s => s.activeCanvasId);
  return tasks(s => id ? s[[project, canvas, id].join('/')] : undefined);
}

export function startTask(key: string, action: PromptTask['action']) {
  const task = { action, start: Date.now() };
  tasks.setState({ [key]: task });
  return (error?: string, cancelled = false) => {
    if (tasks.getState()[key] === task) tasks.setState({ [key]: { ...task, end: Date.now(), error, cancelled } });
  };
}

export function useElapsed(start?: number, end?: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!start || end) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [start, end]);
  return start ? Math.floor(((end ?? Date.now()) - start) / 1000) : 0;
}
