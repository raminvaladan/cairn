"""Groups conventional commit subjects read from standard input (fixture: never run by Cairn or its tests)."""
import sys

GROUPS = {"feat": "Added", "fix": "Fixed", "refactor": "Changed", "perf": "Changed", "revert": "Removed"}


def main() -> None:
    out: dict[str, list[str]] = {}
    for line in sys.stdin:
        kind, _, rest = line.strip().partition(":")
        group = GROUPS.get(kind.split("(")[0])
        if group and rest:
            out.setdefault(group, []).append(rest.strip())
    for group, items in out.items():
        print(f"### {group}")
        for item in items:
            print(f"- {item}")


if __name__ == "__main__":
    main()
