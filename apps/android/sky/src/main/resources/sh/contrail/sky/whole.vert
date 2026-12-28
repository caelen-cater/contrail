attribute vec2 a; varying vec2 vAt; void main() { vAt = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }
