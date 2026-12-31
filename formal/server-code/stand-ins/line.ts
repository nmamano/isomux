// Model only: the companion's sockets. What each side sent waits in its order until the model delivers it.
export type Line = {
  ext: LineSocket;
  office: any;
  toOffice: (string | { close: number })[];
  toCompanion: (string | { close: number })[];
  closed: boolean;
};
export const lines = { all: [] as Line[], opened: (_line: Line) => {} };
class LineSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: any = null;
  onclose: any = null;
  onerror: any = null;
  onmessage: any = null;
  line: Line;
  constructor(_url: string) {
    this.line = {
      ext: this,
      office: null,
      toOffice: [],
      toCompanion: [],
      closed: false,
    };
    lines.all = [...lines.all, this.line];
    lines.opened(this.line);
  }
  send(text: string) {
    if (this.readyState === 1)
      this.line.toOffice = [...this.line.toOffice, text];
  }
  close() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.line.toCompanion = [];
    this.line.toOffice = [...this.line.toOffice, { close: 1000 }];
  }
}
export { LineSocket as WebSocket };
