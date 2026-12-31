// Model only: threads that never start. Their names inside are others, because the search has functions of its own with these names.
class NoWorker {
  constructor(..._args: any[]) {}
}
class NoChannel {
  constructor(..._args: any[]) {}
}
export { NoWorker as Worker, NoChannel as MessageChannel };
