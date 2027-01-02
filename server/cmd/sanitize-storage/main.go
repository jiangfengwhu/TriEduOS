package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func main() {
	var (
		storageDir = flag.String("dir", "./data/uploads", "Local storage root directory")
		categories = flag.String("categories", "avatars", "Comma-separated storage categories to sanitize (empty for all)")
		dryRun     = flag.Bool("dry-run", false, "Scan and report without modifying files")
	)
	flag.Parse()

	store, err := storage.NewLocalStorage(*storageDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to open local storage %q: %v\n", *storageDir, err)
		os.Exit(1)
	}

	var cats []storage.Category
	for part := range strings.SplitSeq(*categories, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			cats = append(cats, storage.Category(trimmed))
		}
	}

	report, err := store.SanitizeStoredImages(context.Background(), cats, *dryRun)
	if err != nil {
		fmt.Fprintf(os.Stderr, "sanitize stored images failed: %v\n", err)
		os.Exit(1)
	}

	out, _ := json.MarshalIndent(report, "", "  ")
	fmt.Println(string(out))
	if report.Failed > 0 {
		os.Exit(2)
	}
}
