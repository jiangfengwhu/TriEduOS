import {
  solveTimetableHeuristic,
  type AutoScheduleInput,
  type AutoScheduleProgress,
  type AutoScheduleResult,
} from "../../shared/timetable-engine";

export type TimetableWorkerRequest = {
  type: "solve";
  input: AutoScheduleInput;
};

export type TimetableWorkerResponse =
  | { type: "progress"; progress: AutoScheduleProgress }
  | { type: "done"; result: AutoScheduleResult }
  | { type: "error"; message: string };

self.addEventListener("message", (event: MessageEvent<TimetableWorkerRequest>) => {
  const data = event.data;
  if (!data || data.type !== "solve") return;

  try {
    const result = solveTimetableHeuristic(data.input, (progress) => {
      const msg: TimetableWorkerResponse = { type: "progress", progress };
      self.postMessage(msg);
    });
    const doneMsg: TimetableWorkerResponse = { type: "done", result };
    self.postMessage(doneMsg);
  } catch (err) {
    const errMsg: TimetableWorkerResponse = {
      type: "error",
      message: err instanceof Error ? err.message : "Timetable solver failed",
    };
    self.postMessage(errMsg);
  }
});
