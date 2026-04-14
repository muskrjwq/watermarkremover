import argparse
import sys
from pathlib import Path


def parse_args():
    parser = argparse.ArgumentParser(description="Run local LaMa inpainting.")
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--mask", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args()


def main():
    args = parse_args()

    model_dir = Path(args.model_dir)
    image_path = Path(args.image)
    mask_path = Path(args.mask)
    output_path = Path(args.output)

    if not model_dir.exists():
        raise FileNotFoundError(f"Model directory not found: {model_dir}")

    if not image_path.exists():
        raise FileNotFoundError(f"Image file not found: {image_path}")

    if not mask_path.exists():
        raise FileNotFoundError(f"Mask file not found: {mask_path}")

    try:
        from PIL import Image
        from simple_lama_inpainting import SimpleLama
    except Exception as exc:
        raise RuntimeError(
            "Missing Python dependencies. Install them with: "
            "pip install -r resources/lama/requirements.txt"
        ) from exc

    try:
        lama = SimpleLama()
        image = Image.open(image_path).convert("RGB")
        mask = Image.open(mask_path).convert("L")
        result = lama(image, mask)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        result.save(output_path)
    except Exception as exc:
        raise RuntimeError(f"LaMa inference failed: {exc}") from exc


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
