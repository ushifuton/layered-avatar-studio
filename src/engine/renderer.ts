// Multi-layer WebGL2 renderer. Each part is a textured grid mesh whose vertex positions (canvas
// pixels) come from RigEvaluator every frame. Textures are premultiplied; `clipTo` is done with
// the stencil buffer (the clip part's coverage, alpha > 0.5, is written first).
import type { PartFrame } from './deform';
import type { RigPart } from './rig-types';

const VS = `#version 300 es
in vec2 aPos;
in vec2 aUv;
uniform vec4 uView; // x, y, w, h of the visible canvas region
out vec2 vUv;
void main() {
  vec2 p = (aPos - uView.xy) / uView.zw;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  vUv = aUv;
}`;

const FS = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uClipWrite; // 1 = writing the stencil mask: discard low alpha
uniform float uBright; // colour factor, 1 = the texture as it is
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vUv);
  if (uClipWrite > 0.5 && c.a < 0.5) discard;
  if (uBright != 1.0) c.rgb = min(c.rgb * uBright, vec3(c.a)); // premultiplied: more than alpha would glow at the edges
  outColor = c * uOpacity;
}`;

interface GpuPart {
  tex: WebGLTexture;
  pos: WebGLBuffer;
  uv: WebGLBuffer;
  idx: WebGLBuffer;
  count: number;
  vao: WebGLVertexArrayObject;
}

export interface DrawOptions {
  view: [number, number, number, number];
  background: [number, number, number, number] | null; // premultiplied RGBA 0..1, null = transparent
  size?: [number, number]; // canvas pixels to draw at (image export); default = the canvas as laid out
  hidden?: ReadonlySet<string>;
  /** Colour factor of the parts (default 1); `unlit` = ids that keep their own colour, e.g. a painted background. */
  brightness?: number;
  unlit?: ReadonlySet<string>;
  /** Extra draws of a part at another depth, e.g. brows shown through the bangs. */
  ghosts?: { id: string; zIndex: number; opacity: number }[];
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error');
  return s;
}

export class LayeredRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly prog: WebGLProgram;
  private readonly loc: { pos: number; uv: number; view: WebGLUniformLocation; opacity: WebGLUniformLocation; clip: WebGLUniformLocation; bright: WebGLUniformLocation };
  private readonly parts = new Map<string, GpuPart>();

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, stencil: true, antialias: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error');
    this.prog = prog;
    this.loc = {
      pos: gl.getAttribLocation(prog, 'aPos'),
      uv: gl.getAttribLocation(prog, 'aUv'),
      view: gl.getUniformLocation(prog, 'uView')!,
      opacity: gl.getUniformLocation(prog, 'uOpacity')!,
      clip: gl.getUniformLocation(prog, 'uClipWrite')!,
      bright: gl.getUniformLocation(prog, 'uBright')!,
    };
  }

  addPart(part: RigPart, image: ImageBitmap): void {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const { cols, rows } = part.mesh;
    const uv = new Float32Array((cols + 1) * (rows + 1) * 2);
    let k = 0;
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { uv[k++] = i / cols; uv[k++] = j / rows; }
    const idx = new Uint16Array(cols * rows * 6);
    k = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
      idx.set([a, b, c, b, d, c], k); k += 6;
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const pos = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, uv.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.loc.pos);
    gl.vertexAttribPointer(this.loc.pos, 2, gl.FLOAT, false, 0, 0);
    const uvb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, uvb);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.loc.uv);
    gl.vertexAttribPointer(this.loc.uv, 2, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.parts.set(part.id, { tex, pos, uv: uvb, idx: ib, count: idx.length, vao });
  }

  private drawPart(f: PartFrame, opacity: number, clipWrite: boolean, opt?: DrawOptions): void {
    const gl = this.gl;
    const g = this.parts.get(f.part.id);
    if (!g) return;
    gl.bindVertexArray(g.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, f.positions);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    gl.uniform1f(this.loc.opacity, opacity);
    gl.uniform1f(this.loc.clip, clipWrite ? 1 : 0);
    // Colours are premultiplied. `add` covers nothing: over a transparent page it leaves as much alpha as normal would,
    // so a glow beside the figure still shows in OBS. `multiply` only darkens what is there and keeps its alpha.
    const { blend } = f.part;
    // what `multiply` darkens has its brightness already
    gl.uniform1f(this.loc.bright, !opt || blend === 'multiply' || opt.unlit?.has(f.part.id) ? 1 : opt.brightness ?? 1);
    if (blend === 'add') gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else if (blend === 'multiply') gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_SHORT, 0);
  }

  draw(frames: PartFrame[], opt: DrawOptions): void {
    const gl = this.gl;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = opt.size ?? [Math.round(this.canvas.clientWidth * dpr), Math.round(this.canvas.clientHeight * dpr)];
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    const bg = opt.background ?? [0, 0, 0, 0];
    gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform4f(this.loc.view, ...opt.view);
    gl.enable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);

    const byId = new Map(frames.map(f => [f.part.id, f]));
    const list: { f: PartFrame; z: number; opacity: number; order: number }[] = [];
    frames.forEach((f, order) => {
      if (opt.hidden?.has(f.part.id) || f.part.visible === false) return;
      list.push({ f, z: f.part.zIndex, opacity: f.opacity, order });
    });
    for (const gh of opt.ghosts ?? []) {
      const f = byId.get(gh.id);
      if (f && gh.opacity > 0 && !opt.hidden?.has(gh.id)) list.push({ f, z: gh.zIndex, opacity: f.opacity * gh.opacity, order: 1e6 });
    }
    list.sort((a, b) => a.z - b.z || a.order - b.order);
    const hiddenOrOff = (f: PartFrame) => opt.hidden?.has(f.part.id) || f.part.visible === false;

    for (const item of list) {
      if (item.opacity <= 0.001) continue;
      const clip = item.f.part.clipTo ? byId.get(item.f.part.clipTo) : undefined;
      if (clip) {
        // a clipped part fades with its clip (e.g. the iris with the eye white)
        if (clip.opacity <= 0.001 || hiddenOrOff(clip)) continue;
        item.opacity *= clip.opacity;
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        gl.colorMask(false, false, false, false);
        this.drawPart(clip, 1, true);
        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawPart(item.f, item.opacity, false, opt);
        gl.disable(gl.STENCIL_TEST);
      } else {
        this.drawPart(item.f, item.opacity, false, opt);
      }
    }
    gl.bindVertexArray(null);
  }

  /** Releases WebGL textures, buffers, VAOs, and shader program (safe on rig reload/re-import). */
  dispose(): void {
    const gl = this.gl;
    for (const g of this.parts.values()) {
      gl.deleteTexture(g.tex);
      gl.deleteBuffer(g.pos);
      gl.deleteBuffer(g.uv);
      gl.deleteBuffer(g.idx);
      gl.deleteVertexArray(g.vao);
    }
    this.parts.clear();
    gl.deleteProgram(this.prog);
  }
}
