import type { AssetStore } from "../model/types";

/** 背景图仍由浏览器保存，不走本机音乐库。 */
export class TrainingMedia {
  image?: HTMLImageElement;
  private pending?: Blob;

  async select(file: Blob) {
    if (file.size > 12 * 1024 * 1024) throw new Error("图片不能超过 12 MB");
    const image = new Image();
    image.src = URL.createObjectURL(file);
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(image.src);
      throw new Error("图片无法读取");
    }
    this.dispose();
    this.image = image;
    this.pending = file;
  }

  async restore(store: AssetStore | null, id: string) {
    if (!id) return;
    const file = await store?.get(id);
    if (!file) throw new Error("本机缺少背景图片，请重新选择文件");
    await this.select(file);
    this.pending = undefined;
  }

  async persist(store: AssetStore | null, id: string) {
    if (!id || !this.pending) return;
    if (!store) throw new Error("本地媒体存储不可用");
    await store.put(id, this.pending);
    this.pending = undefined;
  }

  dispose() {
    if (this.image) URL.revokeObjectURL(this.image.src);
    this.image = undefined;
    this.pending = undefined;
  }
}
