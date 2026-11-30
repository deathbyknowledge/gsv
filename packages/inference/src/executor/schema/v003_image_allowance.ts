export const EXECUTOR_V003_IMAGE_ALLOWANCE = {
  id: 3,
  name: "image_allowance",
  statements: [
    `ALTER TABLE executor_requests ADD COLUMN image_tokens INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE executor_usage ADD COLUMN image_tokens INTEGER NOT NULL DEFAULT 0`,
  ],
} as const;
