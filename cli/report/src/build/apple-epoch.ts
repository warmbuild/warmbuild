export const APPLE_EPOCH_SECONDS = 978_307_200;
export const appleToUnixMs = (seconds: number) => (seconds + APPLE_EPOCH_SECONDS) * 1000;
