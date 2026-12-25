/**
 * Hardware-accelerated WebGL2 Instanced Snowflake Renderer (`#version 300 es`).
 * Draws up to 4,000 rotating multi-depth snowflakes in a single `drawArraysInstanced` call,
 * transferring an ImageBitmap to the main 2D canvas with automatic Canvas 2D fallback.
 */

const VERTEX_SHADER_GLSL = `#version 300 es
layout(location=0) in vec4 from;
layout(location=1) in vec4 to;
layout(location=2) in float alpha;
uniform vec4 sizes;
out vec3 spot;

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 at = (to.xy + corner * to.zw) / sizes.zw * 2.0 - 1.0;
  gl_Position = vec4(at.x, -at.y, 0.0, 1.0);
  spot = vec3((from.xy + corner * from.zw) / sizes.xy, alpha);
}`;

const FRAGMENT_SHADER_GLSL = `#version 300 es
precision highp float;
uniform sampler2D sheet;
in vec3 spot;
out vec4 color;

void main() {
  color = texture(sheet, spot.xy) * spot.z;
}`;

export class WebGL2FlakeRenderer {
  constructor() {
    this.globalAlpha = 1;
    this.canvas = new OffscreenCanvas(1, 1);
    this.gl = this.canvas.getContext('webgl2', {
      antialias: false,
      depth: false,
      failIfMajorPerformanceCaveat: true,
      powerPreference: 'low-power',
    });
    this.sizes = null;
    this.flakes = new Float32Array(9);
    this.used = 0;

    const { gl } = this;
    const program = gl?.createProgram();
    if (!gl || !program) return;

    for (const shaderType of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
      const shader = gl.createShader(shaderType);
      if (shader) {
        gl.shaderSource(
          shader,
          shaderType === gl.VERTEX_SHADER ? VERTEX_SHADER_GLSL : FRAGMENT_SHADER_GLSL
        );
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
    }

    gl.linkProgram(program);
    gl.useProgram(program);
    this.sizes = gl.getUniformLocation(program, 'sizes');

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    // Interleaved 9-float stride (36 bytes): [srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH, alpha]
    for (const [loc, compCount] of [4, 4, 1].entries()) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, compCount, gl.FLOAT, false, 36, loc * 16);
      gl.vertexAttribDivisor(loc, 1);
    }

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  works() {
    return Boolean(this.sizes) && !this.gl?.isContextLost();
  }

  /**
   * Matches `CanvasRenderingContext2D.drawImage(atlas, sx, sy, sw, sh, dx, dy, dw, dh)`
   * so `stampFlake` works seamlessly with either WebGL2 or Canvas 2D fallback!
   */
  drawImage(atlasCanvas, ...coords) {
    const { gl, flakes } = this;
    if (gl && atlasCanvas !== this.sheet) {
      this.sheet = atlasCanvas;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);
    }

    if (this.used === flakes.length) {
      this.flakes = new Float32Array(2 * flakes.length);
      this.flakes.set(flakes);
    }

    for (const val of coords) {
      this.flakes[this.used++] = val;
    }
    this.flakes[this.used++] = this.globalAlpha;
  }

  copyTo(targetCtx2D) {
    const { gl, canvas, sheet, used } = this;
    if (!gl || !sheet || !used) return;
    this.used = 0;

    const { width, height } = targetCtx2D.canvas;
    if (canvas.width !== width || canvas.height !== height) {
      Object.assign(canvas, { width, height });
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }

    const dpr = targetCtx2D.getTransform().a;
    const logicalSize = [width / dpr, height / dpr];

    gl.uniform4f(this.sizes, sheet.width, sheet.height, ...logicalSize);
    gl.bufferData(gl.ARRAY_BUFFER, this.flakes, gl.DYNAMIC_DRAW, 0, used);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, used / 9);

    try {
      const bitmap = canvas.transferToImageBitmap();
      targetCtx2D.drawImage(bitmap, 0, 0, ...logicalSize);
      bitmap.close();
    } catch {
      this.free();
    }
  }

  free() {
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
