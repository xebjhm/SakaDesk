# Face models

The year recap finds and compares faces with two ONNX models from the
[OpenCV model zoo](https://github.com/opencv/opencv_zoo), pinned to commit
`48b10fa505aeb51fbd127fc60a5c660040e823b7`. The `.onnx` files are not
committed (they are git-ignored).

| File | Use | Licence | SHA-256 |
|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | YuNet, finds faces | MIT | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `face_recognition_sface_2021dec.onnx` | SFace, compares faces | Apache-2.0 | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |

Fetch them with `uv run python scripts/fetch_models.py`; the script checks
both digests and downloads only a missing or wrong file. Verify without any
network access (nothing is written) with
`uv run python scripts/fetch_models.py --check`.

The Windows build (`tooling/windows/build_windows.py`) runs the fetch script
before PyInstaller, bundles exactly these two files by name and checks their
digests in the built app. CI caches them for the backend tests.
