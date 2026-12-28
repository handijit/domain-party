/**
 * The processor time this thread has used (ms). What a speed test measures: the time on the wall
 * counts the other programs of a busy computer, this counts the work itself.
 */
const cpuMs = (): number => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

export { cpuMs };
