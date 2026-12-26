# 第三方组件

本项目原创代码采用 [MIT](LICENSE)。以下随包内容单独遵循上游许可。

- [RapidOCR](https://github.com/RapidAI/RapidOCR) 及其贡献者提供 Python 推理封装。内置 [rapidocr-onnxruntime 1.4.4](https://pypi.org/project/rapidocr-onnxruntime/1.4.4/) 原版 wheel，未修改。许可为 [Apache License 2.0](vendor/Apache-2.0.txt)。
- 模型来自 [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) 项目及其贡献者，由 RapidOCR 以 ONNX 格式提供，随同一 wheel 分发，保留 [Apache License 2.0](vendor/Apache-2.0.txt)。包含 ch_PP-OCRv4_det_infer、ch_PP-OCRv4_rec_infer、ch_ppocr_mobile_v2.0_cls_infer。默认识别关闭方向分类。
- wheel 文件名为 rapidocr_onnxruntime-1.4.4-py3-none-any.whl。SHA-256 为 `971d7d5f223a7a808662229df1ef69893809d8457d834e6373d3854bc1782cbf`。本地与容器安装都会验证。
- [运行库清单](requirements.txt)中的其他组件由用户在安装时从 Python 包索引取得，遵循各自许可。使用无界面版 OpenCV，避免容器安装桌面组件。运行时不再单独下载模型。

本项目独立开发，与小红书及以上项目没有官方合作关系。平台名称仅用于说明适用范围。
