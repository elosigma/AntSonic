from __future__ import annotations

import gc
import subprocess
from typing import Any


def clear_vram() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass


def get_gpu_info() -> dict[str, Any]:
    info: dict[str, Any] = {
        "name": "CPU",
        "vram_total_mb": 0,
        "vram_free_mb": 0,
        "cuda_available": False,
    }
    try:
        import torch

        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            free_b, total_b = torch.cuda.mem_get_info(0)
            info["name"] = props.name
            info["vram_total_mb"] = int(total_b // (1024 * 1024))
            info["vram_free_mb"] = int(free_b // (1024 * 1024))
            info["cuda_available"] = True
            return info
    except Exception:
        pass

    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free",
                "--format=csv,noheader,nounits",
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=3,
        )
        line = proc.stdout.strip().splitlines()[0]
        name, total, free = [p.strip() for p in line.split(",")]
        info["name"] = name
        info["vram_total_mb"] = int(float(total))
        info["vram_free_mb"] = int(float(free))
        info["cuda_available"] = False
    except Exception:
        pass

    return info
