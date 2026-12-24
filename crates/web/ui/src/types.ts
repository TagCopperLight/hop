export type TaskStatus = "open" | "done" | "icebox";
export type ViewKind = "inbox" | "ready" | "due" | "waiting" | "blocked" | "icebox" | "done" | "all";

export interface Task {
  id: string;
  title: string;
  body: string | null;
  status: TaskStatus;
  project_path: string | null;
  due: string | null;
  wait_until: string | null;
  recurrence: string | null;
  depends_on: string[];
  blocked_by: string[];
  ready: boolean;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface Project {
  id: string;
  path: string;
  archived: boolean;
  created_at: string;
}

export interface Device {
  id: string;
  name: string;
  acts: boolean;
  created_at: string;
}

export type Me = Pick<Device, "id" | "name" | "acts">;

export interface MeResponse {
  device: Me;
}

export type TaskPatch = Partial<Pick<Task, "title" | "body" | "status" | "due" | "wait_until" | "recurrence">> & {
  project?: string | null;
};

export type NewTask = TaskPatch & Pick<Task, "title">;

export type MirrorPatch = Partial<Pick<MirroredItem, "due" | "wait_until" | "icebox">> & {
  project?: string | null;
};

export interface CompletedTask {
  task: Task;
  next_occurrence: Task | null;
}

export interface TaskEvent {
  id: string;
  task?: Task;
}

export interface MirroredItem {
  id: string;
  source: string;
  repo: string;
  number: number;
  title: string;
  body: string | null;
  url: string;
  project_path: string | null;
  due: string | null;
  wait_until: string | null;
  icebox: boolean;
  depends_on: string[];
  blocked_by: string[];
  ready: boolean;
  updated_at: string;
  synced_at: string;
}
