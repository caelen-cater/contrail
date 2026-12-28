attribute vec2 aAt; uniform vec4 uPane; uniform vec2 uRes;
void main() { gl_Position = vec4((uPane.xy - 1.0 + aAt * (uPane.zw + 2.0)) / uRes * 2.0 - 1.0, 0.0, 1.0); }
