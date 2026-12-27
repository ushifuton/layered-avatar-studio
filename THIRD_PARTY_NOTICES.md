# Third-party notices

## mesh-avatar-studio

The files listed as ported in [docs/porting-plan.md](docs/porting-plan.md) are derived from
mesh-avatar-studio (https://github.com/shinshin86/mesh-avatar-studio), commit
`3619620266740236327debfcf327f898a99dd7b3`. Each ported file names its original path in a header comment.

```text
MIT License

Copyright (c) 2026 Yuki Shindo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Keshin2D

[tools/voice/analyze_vowels.py](tools/voice/analyze_vowels.py) is a Python port of `js/lipsync.js`
from Keshin2D by rotejin (https://github.com/rotejin/Keshin2D), licensed under the MIT License.
The origin and license are also noted in the file header docstring and
[tools/voice/README.md](tools/voice/README.md).

```text
MIT License

Copyright (c) 2026 ろてじん

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## MediaPipe (planned)

When `vendor/mediapipe/` is ported, it will contain the MediaPipe Face Landmarker and Pose Landmarker
models (Copyright The MediaPipe Authors, Apache License 2.0) together with their `LICENSE` and `README.md`,
copied unchanged from mesh-avatar-studio's `vendor/mediapipe/`. The npm package
`@mediapipe/tasks-vision` (Apache-2.0) will be pinned to the same version, 0.10.21.
