// @spektrum/shared — zod contracts shared by web + worker.
export const SHARED_PACKAGE = "@spektrum/shared" as const;

export * from "./preferences";
export * from "./compile";
export * from "./link-access";
export * from "./realtime-bus";
