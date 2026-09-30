// Generated from Hermes 2026.9.24 provider declarations. See scripts/import-provider-media-catalog.py.
export const falImageCatalog = {
  "fal-ai/flux-2/klein/9b": {
    "display": "FLUX 2 Klein 9B",
    "speed": "<1s",
    "strengths": "Fast, crisp text",
    "price": "$0.006/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_inference_steps": 4,
      "output_format": "png",
      "enable_safety_checker": false
    },
    "supports": [
      "enable_safety_checker",
      "image_size",
      "num_inference_steps",
      "output_format",
      "prompt",
      "seed"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/flux-2/klein/9b/edit",
    "edit_supports": [
      "enable_safety_checker",
      "image_urls",
      "num_inference_steps",
      "output_format",
      "prompt",
      "seed"
    ],
    "max_reference_images": 9
  },
  "fal-ai/flux-2-pro": {
    "display": "FLUX 2 Pro",
    "speed": "~6s",
    "strengths": "Studio photorealism",
    "price": "$0.03/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_inference_steps": 50,
      "guidance_scale": 4.5,
      "num_images": 1,
      "output_format": "png",
      "enable_safety_checker": false,
      "safety_tolerance": "5",
      "sync_mode": true
    },
    "supports": [
      "enable_safety_checker",
      "guidance_scale",
      "image_size",
      "num_images",
      "num_inference_steps",
      "output_format",
      "prompt",
      "safety_tolerance",
      "seed",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/flux-2-pro/edit",
    "edit_supports": [
      "enable_safety_checker",
      "guidance_scale",
      "image_urls",
      "num_images",
      "num_inference_steps",
      "output_format",
      "prompt",
      "safety_tolerance",
      "seed",
      "sync_mode"
    ],
    "max_reference_images": 9
  },
  "fal-ai/z-image/turbo": {
    "display": "Z-Image Turbo",
    "speed": "~2s",
    "strengths": "Bilingual EN/CN, 6B",
    "price": "$0.005/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_inference_steps": 8,
      "num_images": 1,
      "output_format": "png",
      "enable_safety_checker": false,
      "enable_prompt_expansion": false
    },
    "supports": [
      "enable_prompt_expansion",
      "enable_safety_checker",
      "image_size",
      "num_images",
      "num_inference_steps",
      "output_format",
      "prompt",
      "seed"
    ],
    "upscale": false
  },
  "fal-ai/nano-banana-pro": {
    "display": "Nano Banana Pro (Gemini 3 Pro Image)",
    "speed": "~8s",
    "strengths": "Gemini 3 Pro, reasoning depth, text rendering",
    "price": "$0.15/image (1K)",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "safety_tolerance": "5",
      "resolution": "1K"
    },
    "supports": [
      "aspect_ratio",
      "enable_web_search",
      "limit_generations",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "safety_tolerance",
      "seed",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/nano-banana-pro/edit",
    "edit_supports": [
      "aspect_ratio",
      "enable_web_search",
      "image_urls",
      "limit_generations",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "safety_tolerance",
      "seed",
      "sync_mode"
    ],
    "max_reference_images": 2
  },
  "fal-ai/nano-banana-2": {
    "display": "Nano Banana 2 (Gemini 3.1 Flash Image)",
    "speed": "~3s",
    "strengths": "Fast reasoning, multilingual text, infographics",
    "price": "Lower-cost Flash tier",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "safety_tolerance": "4",
      "resolution": "1K",
      "limit_generations": true
    },
    "supports": [
      "aspect_ratio",
      "enable_web_search",
      "limit_generations",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "safety_tolerance",
      "seed",
      "sync_mode",
      "system_prompt",
      "thinking_level"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/nano-banana-2/edit",
    "edit_supports": [
      "aspect_ratio",
      "enable_web_search",
      "image_urls",
      "limit_generations",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "safety_tolerance",
      "seed",
      "sync_mode",
      "system_prompt",
      "thinking_level"
    ],
    "max_reference_images": 14
  },
  "fal-ai/gpt-image-1.5": {
    "display": "GPT Image 1.5",
    "speed": "~15s",
    "strengths": "Prompt adherence",
    "price": "$0.034/image",
    "size_style": "gpt_literal",
    "sizes": {
      "landscape": "1536x1024",
      "square": "1024x1024",
      "portrait": "1024x1536"
    },
    "defaults": {
      "quality": "medium",
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "background",
      "image_size",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/gpt-image-1.5/edit",
    "edit_supports": [
      "image_size",
      "image_urls",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "max_reference_images": 16
  },
  "fal-ai/gpt-image-2": {
    "display": "GPT Image 2",
    "speed": "~20s",
    "strengths": "SOTA text rendering + CJK, world-aware photorealism",
    "price": "$0.04–0.06/image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_4_3",
      "square": "square_hd",
      "portrait": "portrait_4_3"
    },
    "defaults": {
      "quality": "medium",
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "image_size",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "openai/gpt-image-2/edit",
    "edit_supports": [
      "image_urls",
      "mask_image_url",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "max_reference_images": 16
  },
  "openai/gpt-image-2.5/flare/text-to-image": {
    "display": "GPT Image 2.5 Flare",
    "speed": "Fast",
    "strengths": "Everyday creation, natural lighting and textures",
    "price": "Token-based pricing",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_4_3",
      "square": "square_hd",
      "portrait": "portrait_4_3"
    },
    "defaults": {
      "quality": "medium",
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "background",
      "image_size",
      "num_images",
      "output_compression",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "openai/gpt-image-2.5/flare/edit",
    "edit_supports": [
      "background",
      "image_size",
      "image_urls",
      "input_fidelity",
      "mask_url",
      "num_images",
      "output_compression",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "max_reference_images": 16
  },
  "openai/gpt-image-2.5/sunburst/text-to-image": {
    "display": "GPT Image 2.5 Sunburst",
    "speed": "Slower",
    "strengths": "Precision editing, subject and composition consistency",
    "price": "Token-based pricing",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_4_3",
      "square": "square_hd",
      "portrait": "portrait_4_3"
    },
    "defaults": {
      "quality": "medium",
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "background",
      "image_size",
      "num_images",
      "output_compression",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "openai/gpt-image-2.5/sunburst/edit",
    "edit_supports": [
      "background",
      "image_size",
      "image_urls",
      "input_fidelity",
      "mask_url",
      "num_images",
      "output_compression",
      "output_format",
      "prompt",
      "quality",
      "sync_mode"
    ],
    "max_reference_images": 16
  },
  "fal-ai/ideogram/v3": {
    "display": "Ideogram V3",
    "speed": "~5s",
    "strengths": "Best typography",
    "price": "$0.03-0.09/image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "rendering_speed": "BALANCED",
      "expand_prompt": true,
      "style": "AUTO"
    },
    "supports": [
      "expand_prompt",
      "image_size",
      "prompt",
      "rendering_speed",
      "seed",
      "style"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/ideogram/v3/edit",
    "edit_supports": [
      "expand_prompt",
      "image_urls",
      "prompt",
      "rendering_speed",
      "seed",
      "style"
    ],
    "max_reference_images": 1
  },
  "fal-ai/recraft/v4/pro/text-to-image": {
    "display": "Recraft V4 Pro",
    "speed": "~8s",
    "strengths": "Design, brand systems, production-ready",
    "price": "$0.25/image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "enable_safety_checker": false
    },
    "supports": [
      "background_color",
      "colors",
      "enable_safety_checker",
      "image_size",
      "prompt"
    ],
    "upscale": false
  },
  "fal-ai/qwen-image": {
    "display": "Qwen Image",
    "speed": "~12s",
    "strengths": "LLM-based, complex text",
    "price": "$0.02/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_inference_steps": 30,
      "guidance_scale": 2.5,
      "num_images": 1,
      "output_format": "png",
      "acceleration": "regular"
    },
    "supports": [
      "acceleration",
      "guidance_scale",
      "image_size",
      "num_images",
      "num_inference_steps",
      "output_format",
      "prompt",
      "seed",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/qwen-image-2/pro/edit",
    "edit_supports": [
      "acceleration",
      "guidance_scale",
      "image_urls",
      "num_images",
      "num_inference_steps",
      "output_format",
      "prompt",
      "seed",
      "sync_mode"
    ],
    "max_reference_images": 3
  },
  "fal-ai/krea/v2/medium/text-to-image": {
    "display": "Krea 2 Medium",
    "speed": "~15-25s",
    "strengths": "Illustration, anime, painting, expressive/artistic styles",
    "price": "$0.030 (text) / $0.035 (style refs)",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "creativity": "medium"
    },
    "supports": [
      "aspect_ratio",
      "creativity",
      "image_style_references",
      "prompt",
      "seed"
    ],
    "upscale": false
  },
  "fal-ai/krea/v2/large/text-to-image": {
    "display": "Krea 2 Large",
    "speed": "~25-60s",
    "strengths": "Photorealism, raw textured looks (motion blur, grain, film)",
    "price": "$0.060 (text) / $0.065 (style refs)",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "creativity": "medium"
    },
    "supports": [
      "aspect_ratio",
      "creativity",
      "image_style_references",
      "prompt",
      "seed"
    ],
    "upscale": false
  },
  "bytedance/seedream/v5/pro/text-to-image": {
    "display": "Seedream 5.0 Pro",
    "speed": "~10s",
    "strengths": "ByteDance flagship, dense layouts, native text in 14 languages",
    "price": "$0.0675/image (≤1536²)",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": {
        "width": 2048,
        "height": 1152
      },
      "square": {
        "width": 1536,
        "height": 1536
      },
      "portrait": {
        "width": 1152,
        "height": 2048
      }
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "enable_safety_checker": false
    },
    "supports": [
      "enable_safety_checker",
      "image_size",
      "num_images",
      "output_format",
      "prompt",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "bytedance/seedream/v5/pro/edit",
    "edit_supports": [
      "enable_safety_checker",
      "image_size",
      "image_urls",
      "num_images",
      "output_format",
      "prompt",
      "sync_mode"
    ],
    "max_reference_images": 10
  },
  "bytedance/seedream/v5/lite/text-to-image": {
    "display": "Seedream 5.0 Lite",
    "speed": "~5s",
    "strengths": "Fast/cheap Seedream tier, high-res output",
    "price": "$0.035/image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_images": 1,
      "enable_safety_checker": false
    },
    "supports": [
      "enable_safety_checker",
      "image_size",
      "max_images",
      "num_images",
      "prompt",
      "sync_mode"
    ],
    "upscale": false
  },
  "ideogram/v4/instant": {
    "display": "Ideogram V4 (Instant)",
    "speed": "<1s",
    "strengths": "Latest Ideogram typography, posters/logos, instant",
    "price": "$0.0075/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "expansion_model": "Medium",
      "output_format": "png",
      "enable_safety_checker": false
    },
    "supports": [
      "enable_safety_checker",
      "expansion_model",
      "image_size",
      "num_images",
      "output_format",
      "prompt",
      "seed",
      "sync_mode"
    ],
    "upscale": false
  },
  "ideogram/v4/fast": {
    "display": "Ideogram V4 (Fast)",
    "speed": "~1s",
    "strengths": "Ideogram V4 quality tiers via rendering_speed",
    "price": "$0.005-0.018/MP",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "expansion_model": "Medium",
      "rendering_speed": "BALANCED"
    },
    "supports": [
      "expansion_model",
      "image_size",
      "num_images",
      "prompt",
      "rendering_speed",
      "seed",
      "sync_mode"
    ],
    "upscale": false
  },
  "alibaba/qwen-image-3/text-to-image": {
    "display": "Qwen Image 3",
    "speed": "~8s",
    "strengths": "Complex CN/EN text rendering, prompt-guided resolution",
    "price": "$0.04 (1K) / $0.075 (2K) per image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "enable_prompt_expansion": false,
      "enable_safety_checker": false
    },
    "supports": [
      "enable_prompt_expansion",
      "enable_safety_checker",
      "image_size",
      "negative_prompt",
      "num_images",
      "output_format",
      "prompt",
      "seed",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "alibaba/qwen-image-3/edit",
    "edit_supports": [
      "enable_prompt_expansion",
      "enable_safety_checker",
      "image_urls",
      "negative_prompt",
      "num_images",
      "output_format",
      "prompt",
      "seed",
      "sync_mode"
    ],
    "max_reference_images": 3
  },
  "microsoft/mai-image-2.5-pro": {
    "display": "MAI Image 2.5 Pro",
    "speed": "~10s",
    "strengths": "Microsoft flagship, hero imagery, precise typography",
    "price": "~$0.17/image",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "aspect_ratio",
      "num_images",
      "output_format",
      "prompt",
      "sync_mode"
    ],
    "upscale": false
  },
  "google/nano-banana-2-lite": {
    "display": "Nano Banana 2 Lite",
    "speed": "<2s",
    "strengths": "Gemini image family, sub-2s, 14 aspect ratios incl. extreme",
    "price": "~$0.04/image (1K fixed)",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "safety_tolerance": "5"
    },
    "supports": [
      "aspect_ratio",
      "limit_generations",
      "num_images",
      "output_format",
      "prompt",
      "safety_tolerance",
      "seed",
      "sync_mode",
      "system_prompt",
      "thinking_level"
    ],
    "upscale": false,
    "edit_endpoint": "google/nano-banana-2-lite/edit",
    "edit_supports": [
      "aspect_ratio",
      "image_urls",
      "num_images",
      "output_format",
      "prompt",
      "safety_tolerance",
      "seed",
      "sync_mode",
      "system_prompt"
    ],
    "max_reference_images": 4
  },
  "fal-ai/recraft/v4.1/text-to-image": {
    "display": "Recraft V4.1",
    "speed": "~8s",
    "strengths": "Design-first raster, brand systems, editorial",
    "price": "$0.035/image",
    "size_style": "image_size_preset",
    "sizes": {
      "landscape": "landscape_16_9",
      "square": "square_hd",
      "portrait": "portrait_16_9"
    },
    "defaults": {
      "enable_safety_checker": false
    },
    "supports": [
      "background_color",
      "colors",
      "enable_safety_checker",
      "image_size",
      "prompt"
    ],
    "upscale": false
  },
  "xai/grok-imagine-image/v2.0/text-to-image": {
    "display": "Grok Imagine Image 2.0",
    "speed": "~5s",
    "strengths": "xAI. Design-grade typography/layout, instruction following",
    "price": "$0.06/image (1K medium)",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "resolution": "1k",
      "quality": "medium"
    },
    "supports": [
      "aspect_ratio",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "resolution",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "xai/grok-imagine-image/v2.0/edit",
    "edit_supports": [
      "image_urls",
      "num_images",
      "output_format",
      "prompt",
      "quality",
      "resolution",
      "sync_mode"
    ],
    "max_reference_images": 3
  },
  "fal-ai/kling-image/v3/text-to-image": {
    "display": "Kling Image v3",
    "speed": "~10s",
    "strengths": "Kuaishou. Realistic detail, cheap native 2K, wide AR set",
    "price": "$0.028/image",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png",
      "resolution": "2K"
    },
    "supports": [
      "aspect_ratio",
      "negative_prompt",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "fal-ai/kling-image/v3/image-to-image",
    "edit_supports": [
      "aspect_ratio",
      "image_url",
      "num_images",
      "output_format",
      "prompt",
      "resolution",
      "sync_mode"
    ],
    "max_reference_images": 1,
    "edit_image_param": "image_url"
  },
  "meta/muse-image/text-to-image": {
    "display": "Meta Muse Image",
    "speed": "~5s",
    "strengths": "Meta. Realism + typography at commodity price",
    "price": "$0.01/image",
    "size_style": "aspect_ratio",
    "sizes": {
      "landscape": "16:9",
      "square": "1:1",
      "portrait": "9:16"
    },
    "defaults": {
      "num_images": 1,
      "output_format": "png"
    },
    "supports": [
      "aspect_ratio",
      "num_images",
      "output_format",
      "prompt",
      "sync_mode"
    ],
    "upscale": false,
    "edit_endpoint": "meta/muse-image/edit",
    "edit_supports": [
      "image_urls",
      "num_images",
      "output_format",
      "prompt",
      "sync_mode"
    ],
    "max_reference_images": 10
  }
};
export const falVideoCatalog = {
  "ltx-2.3": {
    "display": "LTX 2.3 (22B)",
    "speed": "~30-60s",
    "price": "cheap",
    "tier": "cheap",
    "strengths": "22B model with native audio generation. Affordable.",
    "text_endpoint": "fal-ai/ltx-2.3-22b/text-to-video",
    "image_endpoint": "fal-ai/ltx-2.3-22b/image-to-video",
    "aspect_ratios": null,
    "resolutions": null,
    "durations": null,
    "audio": true,
    "negative": true,
    "seed": true
  },
  "ltx-2.5": {
    "display": "LTX 2.5",
    "speed": "~30-90s",
    "price": "cheap",
    "tier": "cheap",
    "strengths": "Lightricks open-source audio-video model. Native audio, up to 20s / 4K (i2v), camera-motion presets.",
    "text_endpoint": "lightricks/ltx-2.5/text-to-video/fast",
    "image_endpoint": "lightricks/ltx-2.5/image-to-video/fast",
    "aspect_ratios": [
      "16:9",
      "9:16"
    ],
    "resolutions": [
      "720p",
      "1080p",
      "1440p",
      "2160p"
    ],
    "durations": [
      6,
      20
    ],
    "audio": true,
    "negative": false,
    "seed": false,
    "duration_int": true,
    "resolution_aliases": {
      "2k": "1440p",
      "4k": "2160p"
    },
    "duration_enum": [
      6,
      8,
      10,
      12,
      14,
      16,
      18,
      20
    ],
    "duration_cap_by_resolution": {
      "1440p": 10,
      "2160p": 10
    }
  },
  "pixverse-v6": {
    "display": "Pixverse v6",
    "speed": "~30-90s",
    "price": "cheap",
    "tier": "cheap",
    "strengths": "Affordable. Negative prompts. 1-15s durations.",
    "text_endpoint": "fal-ai/pixverse/v6/text-to-video",
    "image_endpoint": "fal-ai/pixverse/v6/image-to-video",
    "aspect_ratios": null,
    "resolutions": [
      "360p",
      "540p",
      "720p",
      "1080p"
    ],
    "durations": [
      1,
      15
    ],
    "audio": true,
    "negative": true,
    "seed": true
  },
  "seedance-2.0-mini": {
    "display": "Seedance 2.0 Mini",
    "speed": "~30-90s",
    "price": "cheap",
    "tier": "cheap",
    "strengths": "ByteDance. Faster/cheaper Seedance tier, audio + lip-sync, 4-15s.",
    "text_endpoint": "bytedance/seedance-2.0/mini/text-to-video",
    "image_endpoint": "bytedance/seedance-2.0/mini/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p"
    ],
    "durations": [
      4,
      15
    ],
    "audio": true,
    "negative": false,
    "seed": false
  },
  "veo3.1": {
    "display": "Veo 3.1",
    "speed": "~60-120s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Google DeepMind. Cinematic, native audio, strong prompt adherence.",
    "text_endpoint": "fal-ai/veo3.1",
    "image_endpoint": "fal-ai/veo3.1/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16"
    ],
    "resolutions": [
      "720p",
      "1080p",
      "4k"
    ],
    "durations": [
      4,
      8
    ],
    "audio": true,
    "negative": true,
    "seed": true,
    "duration_enum": [
      4,
      6,
      8
    ],
    "duration_suffix": "s"
  },
  "seedance-2.0": {
    "display": "Seedance 2.0",
    "speed": "~60-120s",
    "price": "premium",
    "tier": "premium",
    "strengths": "ByteDance. Cinematic, synchronized audio + lip-sync, 4-15s.",
    "text_endpoint": "bytedance/seedance-2.0/text-to-video",
    "image_endpoint": "bytedance/seedance-2.0/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p",
      "1080p"
    ],
    "durations": [
      4,
      15
    ],
    "audio": true,
    "negative": false,
    "seed": false
  },
  "seedance-2.5": {
    "display": "Seedance 2.5",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "ByteDance flagship. Native 30s single-pass, audio in the same latent space, lip-sync.",
    "text_endpoint": "bytedance/seedance-2.5/text-to-video",
    "image_endpoint": "bytedance/seedance-2.5/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p"
    ],
    "durations": [
      4,
      30
    ],
    "audio": true,
    "negative": false,
    "seed": false,
    "image_drop_keys": [
      "aspect_ratio"
    ]
  },
  "minimax-h3": {
    "display": "MiniMax H3",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "MiniMax frontier. Native 2K (up to 4K), 5-15s, seven aspect ratios.",
    "text_endpoint": "minimax/h3/text-to-video",
    "image_endpoint": "minimax/h3/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "768P",
      "2K",
      "4K"
    ],
    "durations": [
      5,
      15
    ],
    "audio": false,
    "negative": false,
    "seed": false,
    "duration_int": true,
    "image_drop_keys": [
      "aspect_ratio"
    ],
    "resolution_aliases": {
      "480p": "768P",
      "540p": "768P",
      "720p": "768P",
      "768p": "768P",
      "1080p": "2K",
      "2k": "2K",
      "4k": "4K",
      "2160p": "4K"
    },
    "audio_native": true
  },
  "minimax-h3-max": {
    "display": "MiniMax H3 Max (fal post-train)",
    "speed": "~5-30s",
    "price": "premium",
    "tier": "premium",
    "strengths": "fal's post-trained MiniMax H3. Top-ranked quality/prompt adherence/aesthetics, 768p in seconds, 5-15s.",
    "text_endpoint": "minimax/h3-max/text-to-video",
    "image_endpoint": "minimax/h3-max/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480P",
      "768P"
    ],
    "durations": [
      5,
      15
    ],
    "audio": false,
    "negative": false,
    "seed": true,
    "duration_int": true,
    "image_drop_keys": [
      "aspect_ratio"
    ],
    "resolution_aliases": {
      "480p": "480P",
      "540p": "480P",
      "720p": "768P",
      "768p": "768P",
      "1080p": "768P",
      "2k": "768P",
      "4k": "768P",
      "2160p": "768P"
    },
    "static_payload": {
      "prompt_expansion_mode": "balanced"
    },
    "audio_native": true
  },
  "minimax-h3-max-turbo": {
    "display": "MiniMax H3 Max Turbo (fal post-train)",
    "speed": "~5-20s",
    "price": "premium",
    "tier": "premium",
    "strengths": "fal's throughput-tuned H3 Max variant. Near-Max quality at a fraction of the price/latency, 480P-1080P, 5-15s.",
    "text_endpoint": "minimax/h3-max-turbo/text-to-video",
    "image_endpoint": "minimax/h3-max-turbo/image-to-video",
    "aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480P",
      "768P",
      "1080P"
    ],
    "durations": [
      5,
      15
    ],
    "audio": false,
    "negative": false,
    "seed": true,
    "duration_int": true,
    "image_drop_keys": [
      "aspect_ratio"
    ],
    "resolution_aliases": {
      "480p": "480P",
      "540p": "480P",
      "720p": "768P",
      "768p": "768P",
      "1080p": "1080P",
      "2k": "1080P",
      "4k": "1080P",
      "2160p": "1080P"
    },
    "static_payload": {
      "prompt_expansion_mode": "balanced"
    },
    "audio_native": true
  },
  "flux-3": {
    "display": "FLUX 3 (via FAL)",
    "speed": "~60-120s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Black Forest Labs frontier video. Native audio, 5-20s, 8 aspect ratios.",
    "text_endpoint": "blackforestlabs/flux-3/text-to-video",
    "image_endpoint": "blackforestlabs/flux-3/image-to-video",
    "aspect_ratios": [
      "21:9",
      "2:1",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "720p",
      "1080p"
    ],
    "durations": [
      5,
      20
    ],
    "audio": true,
    "negative": false,
    "seed": false,
    "duration_int": true
  },
  "grok-imagine-1.5": {
    "display": "Grok Imagine 1.5 (via FAL)",
    "speed": "~30-90s",
    "price": "premium",
    "tier": "premium",
    "strengths": "xAI. Fast stylized video with audio, 1-15s, cheap per second.",
    "text_endpoint": "xai/grok-imagine-video/v1.5/text-to-video",
    "image_endpoint": "xai/grok-imagine-video/v1.5/image-to-video",
    "aspect_ratios": [
      "16:9",
      "4:3",
      "3:2",
      "1:1",
      "2:3",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p",
      "1080p"
    ],
    "durations": [
      1,
      15
    ],
    "audio": false,
    "negative": false,
    "seed": false,
    "duration_int": true,
    "image_drop_keys": [
      "aspect_ratio"
    ],
    "audio_native": true
  },
  "gemini-omni-flash": {
    "display": "Gemini Omni Flash 1.1 (via FAL)",
    "speed": "~60-120s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Google. Text & image to video with native audio, physics-grounded motion, up to 4K, 3-10s.",
    "text_endpoint": "google/gemini-omni-flash/v1.1/text-to-video",
    "image_endpoint": "google/gemini-omni-flash/v1.1/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16"
    ],
    "resolutions": [
      "360p",
      "720p",
      "1080p",
      "4k"
    ],
    "durations": [
      3,
      10
    ],
    "audio": false,
    "negative": false,
    "seed": false,
    "duration_int": true,
    "audio_native": true
  },
  "kling-v3": {
    "display": "Kling 3.0 (Standard)",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Kuaishou frontier core model. Cinematic motion, native audio, 3-15s.",
    "text_endpoint": "fal-ai/kling-video/v3/standard/text-to-video",
    "image_endpoint": "fal-ai/kling-video/v3/standard/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16",
      "1:1"
    ],
    "resolutions": null,
    "durations": [
      3,
      15
    ],
    "audio": true,
    "negative": true,
    "seed": false,
    "image_param_key": "start_image_url",
    "image_drop_keys": [
      "aspect_ratio"
    ]
  },
  "kling-v3-pro": {
    "display": "Kling 3.0 Pro",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Kling 3.0 top quality tier. Cinematic motion, native audio, 3-15s.",
    "text_endpoint": "fal-ai/kling-video/v3/pro/text-to-video",
    "image_endpoint": "fal-ai/kling-video/v3/pro/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16",
      "1:1"
    ],
    "resolutions": null,
    "durations": [
      3,
      15
    ],
    "audio": true,
    "negative": true,
    "seed": false,
    "image_param_key": "start_image_url",
    "image_drop_keys": [
      "aspect_ratio"
    ]
  },
  "kling-v3-4k": {
    "display": "Kling v3 4K",
    "speed": "~120-300s",
    "price": "premium",
    "tier": "premium",
    "strengths": "4K output, native audio (Chinese/English), 3-15s.",
    "text_endpoint": "fal-ai/kling-video/v3/4k/text-to-video",
    "image_endpoint": "fal-ai/kling-video/v3/4k/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16",
      "1:1"
    ],
    "resolutions": null,
    "durations": [
      3,
      15
    ],
    "audio": true,
    "negative": true,
    "seed": true,
    "image_param_key": "start_image_url"
  },
  "kling-o3": {
    "display": "Kling O3 (Standard)",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Kuaishou frontier. Multi-shot native storytelling, optional audio, 3-15s.",
    "text_endpoint": "fal-ai/kling-video/o3/standard/text-to-video",
    "image_endpoint": "fal-ai/kling-video/o3/standard/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16",
      "1:1"
    ],
    "resolutions": null,
    "durations": [
      3,
      15
    ],
    "audio": true,
    "negative": false,
    "seed": false,
    "image_drop_keys": [
      "aspect_ratio"
    ]
  },
  "wan-3.0": {
    "display": "Wan 3.0",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Alibaba latest gen. 2-30s clips, native audio, up to 1080p, lip-sync.",
    "text_endpoint": "alibaba/wan-3.0/text-to-video",
    "image_endpoint": "alibaba/wan-3.0/image-to-video",
    "aspect_ratios": [
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p",
      "1080p"
    ],
    "durations": [
      2,
      30
    ],
    "audio": true,
    "negative": false,
    "seed": true,
    "image_param_key": "start_image_url",
    "duration_int": true,
    "audio_param_key": "audio"
  },
  "wan-3.0-prime": {
    "display": "Wan 3.0 Prime",
    "speed": "~60-180s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Alibaba premium tier. Faster iteration, higher fidelity, 2-30s, native audio.",
    "text_endpoint": "alibaba/wan-3.0-prime/text-to-video",
    "image_endpoint": "alibaba/wan-3.0-prime/image-to-video",
    "aspect_ratios": [
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "resolutions": [
      "480p",
      "720p",
      "1080p"
    ],
    "durations": [
      2,
      30
    ],
    "audio": true,
    "negative": false,
    "seed": true,
    "image_param_key": "start_image_url",
    "duration_int": true,
    "audio_param_key": "audio"
  },
  "happy-horse": {
    "display": "Happy Horse 1.1",
    "speed": "~60-120s",
    "price": "premium",
    "tier": "premium",
    "strengths": "Alibaba flagship. 1080p, native audio + multilingual lip-sync, 3-15s, nine aspect ratios.",
    "text_endpoint": "alibaba/happy-horse/v1.1/text-to-video",
    "image_endpoint": "alibaba/happy-horse/v1.1/image-to-video",
    "aspect_ratios": [
      "16:9",
      "9:16",
      "1:1",
      "4:3",
      "3:4",
      "21:9",
      "9:21",
      "5:4",
      "4:5"
    ],
    "resolutions": [
      "720p",
      "1080p"
    ],
    "durations": [
      3,
      15
    ],
    "audio": false,
    "negative": false,
    "seed": true,
    "duration_int": true,
    "image_drop_keys": [
      "aspect_ratio"
    ],
    "audio_native": true
  }
};
export const openRouterImageCatalog = {
  "google/gemini-3.1-flash-lite-image": {
    "display": "Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)",
    "strengths": "Cheap and fast; 14 exact aspect ratios; 14 reference images",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": false,
    "resolutions": [
      "1K"
    ],
    "aspect_ratios": [
      "1:1",
      "1:4",
      "1:8",
      "2:3",
      "3:2",
      "3:4",
      "4:1",
      "4:3",
      "4:5",
      "5:4",
      "8:1",
      "9:16",
      "16:9",
      "21:9"
    ],
    "max_n": 1,
    "max_refs": 14
  },
  "google/gemini-3.1-flash-image": {
    "display": "Nano Banana 2 (Gemini 3.1 Flash Image)",
    "strengths": "Same ratios as Lite plus resolution control (512/1K/2K/4K)",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": false,
    "resolutions": [
      "512",
      "1K",
      "2K",
      "4K"
    ],
    "aspect_ratios": [
      "1:1",
      "1:4",
      "1:8",
      "2:3",
      "3:2",
      "3:4",
      "4:1",
      "4:3",
      "4:5",
      "5:4",
      "8:1",
      "9:16",
      "16:9",
      "21:9"
    ],
    "max_n": 1,
    "max_refs": 14
  },
  "openai/gpt-image-2": {
    "display": "OpenAI GPT Image 2",
    "strengths": "Best editing fidelity; up to 16 references; strongest prompt adherence",
    "quality": [
      "auto",
      "low",
      "medium",
      "high"
    ],
    "background": [
      "auto",
      "opaque"
    ],
    "output_format": [],
    "compression": true,
    "seed": false,
    "resolutions": [],
    "aspect_ratios": [
      "1:1",
      "3:2",
      "2:3",
      "4:3",
      "3:4",
      "16:9",
      "9:16",
      "21:9",
      "auto"
    ],
    "max_n": 10,
    "max_refs": 16
  },
  "openai/gpt-image-1-mini": {
    "display": "OpenAI GPT Image 1 Mini",
    "strengths": "The only model here with background=transparent (cut-out PNG)",
    "quality": [
      "auto",
      "low",
      "medium",
      "high"
    ],
    "background": [
      "auto",
      "transparent",
      "opaque"
    ],
    "output_format": [],
    "compression": true,
    "seed": false,
    "resolutions": [],
    "aspect_ratios": [
      "1:1",
      "3:2",
      "2:3",
      "auto"
    ],
    "max_n": 10,
    "max_refs": 16
  },
  "microsoft/mai-image-2.5": {
    "display": "Microsoft MAI-Image-2.5",
    "strengths": "Standard ratios; a good second opinion next to Gemini",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": false,
    "resolutions": [],
    "aspect_ratios": [
      "1:1",
      "4:3",
      "3:4",
      "16:9",
      "9:16",
      "3:2",
      "2:3",
      "auto"
    ],
    "max_n": 1,
    "max_refs": 1
  },
  "microsoft/mai-image-2.5-pro": {
    "display": "Microsoft MAI-Image-2.5 Pro",
    "strengths": "Reach for it when gpt-image-2 misses the brief",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": false,
    "resolutions": [],
    "aspect_ratios": [
      "1:1",
      "4:3",
      "3:4",
      "16:9",
      "9:16",
      "3:2",
      "2:3",
      "auto"
    ],
    "max_n": 1,
    "max_refs": 1
  },
  "x-ai/grok-imagine-image-quality": {
    "display": "Grok Imagine (Image Quality)",
    "strengths": "Photoreal; widest exotic-ratio set (9:19.5, 20:9, 2:1 …); 1K/2K",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": false,
    "resolutions": [
      "1K",
      "2K"
    ],
    "aspect_ratios": [
      "1:1",
      "3:4",
      "4:3",
      "9:16",
      "16:9",
      "2:3",
      "3:2",
      "9:19.5",
      "19.5:9",
      "9:20",
      "20:9",
      "1:2",
      "2:1",
      "auto"
    ],
    "max_n": 1,
    "max_refs": 3
  },
  "krea/krea-2-medium": {
    "display": "Krea 2 Medium",
    "strengths": "Realistic, expressive styles; deterministic via seed",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": true,
    "resolutions": [
      "1K"
    ],
    "aspect_ratios": [
      "1:1",
      "4:3",
      "3:2",
      "16:9",
      "4:5",
      "2:3",
      "9:16"
    ],
    "max_n": 1,
    "max_refs": 1
  },
  "krea/krea-2-medium-turbo": {
    "display": "Krea 2 Medium Turbo",
    "strengths": "Cheapest here — bulk content, cards, thumbnails; seed support",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": true,
    "resolutions": [
      "1K"
    ],
    "aspect_ratios": [
      "1:1",
      "4:3",
      "3:2",
      "16:9",
      "4:5",
      "2:3",
      "9:16"
    ],
    "max_n": 1,
    "max_refs": 1
  },
  "qwen/qwen-image-3-pro": {
    "display": "Qwen Image 3 Pro",
    "strengths": "Precise small text and detail rendering; n up to 6; 1K/2K; seed",
    "quality": [],
    "background": [],
    "output_format": [],
    "compression": false,
    "seed": true,
    "resolutions": [
      "1K",
      "2K"
    ],
    "aspect_ratios": [
      "1:1",
      "1:2",
      "1:4",
      "2:1",
      "2:3",
      "3:2",
      "3:4",
      "4:1",
      "4:3",
      "4:5",
      "5:4",
      "9:16",
      "16:9"
    ],
    "max_n": 6,
    "max_refs": 4
  }
};
export const openRouterVideoCatalog = [
  {
    "id": "minimax/hailuo-3-max",
    "name": "MiniMax: Hailuo 3 Max",
    "supported_durations": [
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15
    ],
    "supported_resolutions": [
      "768p",
      "480p"
    ],
    "supported_aspect_ratios": [
      "21:9",
      "16:9",
      "4:3",
      "1:1",
      "3:4",
      "9:16"
    ],
    "supported_frame_images": [
      "first_frame",
      "last_frame"
    ],
    "generate_audio": false,
    "seed": false,
    "pricing_skus": {
      "duration_seconds_480p": "0.05",
      "duration_seconds_768p": "0.08"
    }
  }
];
export const kreaImageCatalog = {
  "krea-2-medium": {
    "display": "Krea 2 Medium",
    "speed": "~15-25s",
    "strengths": "Illustration, anime, painting, expressive styles. Faster + cheaper.",
    "price": "$0.030 (text) / $0.035 (style refs) / $0.040 (moodboards)",
    "path": "medium",
    "upscale": false
  },
  "krea-2-large": {
    "display": "Krea 2 Large",
    "speed": "~25-60s",
    "strengths": "Photorealism, raw textured looks (motion blur, grain), expressive styles.",
    "price": "$0.060 (text) / $0.065 (style refs) / $0.070 (moodboards)",
    "path": "large",
    "upscale": false
  },
  "krea-2-medium-turbo": {
    "display": "Krea 2 Medium Turbo",
    "speed": "~8-15s",
    "strengths": "Fastest Krea 2 — medium quality at lower latency / cost.",
    "price": "$0.015 (text) / $0.0175 (style refs)",
    "path": "medium-turbo",
    "upscale": false
  }
};
