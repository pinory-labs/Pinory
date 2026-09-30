"""Import declaration-only catalogs from a checked-out Hermes snapshot (no provider imports).

Usage: python scripts/import-provider-media-catalog.py <source-root>
The emitted catalog is shared by the settings UI, tool schemas and executors.
"""
import ast
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])


def catalog(path, target, helpers, constants):
    tree = ast.parse((root / path).read_text(encoding="utf-8"))
    selected = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in helpers:
            # Catalog builders have no side effects. Drop annotations to avoid runtime typing imports.
            node.returns = None
            for arg in [*node.args.args, *node.args.kwonlyargs]:
                arg.annotation = None
            if node.args.kwarg:
                node.args.kwarg.annotation = None
            selected.append(node)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            names = [n.id for n in node.targets if isinstance(n, ast.Name)] if isinstance(node, ast.Assign) else [node.target.id]
            if any(name in {*constants, target} for name in names):
                selected.append(ast.Assign(targets=[ast.Name(id=names[0], ctx=ast.Store())], value=node.value))
    namespace = {}
    exec(compile(ast.fix_missing_locations(ast.Module(body=selected, type_ignores=[])), path, "exec"), namespace)
    return namespace[target]


data = {
    "falImageCatalog": catalog("tools/image_generation_catalog.py", "FAL_MODELS", {"_model"},
                               {"_PRESET_SIZES", "_ASPECT_SIZES", "_DEFAULT_SIZES"}),
    "falVideoCatalog": catalog("plugins/video_gen/fal/__init__.py", "FAL_FAMILIES", {"_family"},
                               {"_SIX_ASPECTS", "_H3_ALIASES", "_H3_MAX_ALIASES", "_H3_MAX_TURBO_ALIASES"}),
    "openRouterImageCatalog": catalog("plugins/image_gen/openrouter/__init__.py", "_IMAGE_API_MODELS", {"_image_api_model"},
                                      {"_GEMINI_RATIOS", "_MAI_RATIOS", "_KREA_RATIOS", "_OPENAI_QUALITY", "_NO_KNOBS"}),
    "openRouterVideoCatalog": catalog("plugins/video_gen/openrouter/__init__.py", "_FALLBACK_CATALOG", set(), {"DEFAULT_MODEL"}),
    "kreaImageCatalog": catalog("plugins/image_gen/krea/__init__.py", "_MODELS", set(), set()),
}
output = "// Generated from Hermes 2026.9.24 provider declarations. See scripts/import-provider-media-catalog.py.\n"
for name, entries in data.items():
    output += f"export const {name} = " + json.dumps(entries, ensure_ascii=False, indent=2,
                                                     default=lambda value: sorted(value) if isinstance(value, set) else value) + ";\n"
Path("app/shared/provider-media-catalog.ts").write_text(output, encoding="utf-8")
print({key: len(value) for key, value in data.items()})
