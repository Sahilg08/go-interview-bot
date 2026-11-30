package main

// Exports the question bank (pre-rendered to Telegram HTML) and current progress
// as JSON for the Cloudflare Worker version of the bot (worker/).
//
//   go run . -export-worker worker/src

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type exportQuestion struct {
	ID     string `json:"id"`
	Module int    `json:"m"`
	Level  string `json:"lv"`
	Q      string `json:"q"`  // question HTML
	A      string `json:"a"`  // answer HTML (with code blocks)
	Tip    string `json:"t"`  // interview angle HTML
	Title  string `json:"ti"` // plain one-line title (search results)
	Search string `json:"s"`  // lowercase searchable text: question + tip + module title
}

type exportModule struct {
	N     int      `json:"n"`
	Title string   `json:"title"`
	Notes []string `json:"notes"` // HTML chunks, each fits one Telegram message
}

type exportBank struct {
	Modules   []exportModule   `json:"modules"`
	Questions []exportQuestion `json:"questions"`
}

func exportWorker(bank *Bank, dataDir, outDir string) error {
	var eb exportBank
	for _, m := range bank.Modules {
		em := exportModule{N: m.N, Title: m.Title}
		for _, c := range chunkMD(m.Notes, 3000) {
			em.Notes = append(em.Notes, md(c))
		}
		eb.Modules = append(eb.Modules, em)
	}
	for _, q := range bank.All {
		eb.Questions = append(eb.Questions, exportQuestion{
			ID: q.ID, Module: q.Module, Level: q.Level,
			Q: md(q.Q), A: md(q.A), Tip: md(q.Tip),
			Title:  plainTitle(q.Q, 70),
			Search: strings.ToLower(q.Q + " " + q.Tip + " " + bank.Module(q.Module).Title),
		})
	}
	data, err := json.Marshal(eb)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(outDir, "bank.json"), data, 0o644); err != nil {
		return err
	}

	// Seed progress from the GitHub-hosted bot so nothing is lost when switching.
	store, err := OpenStore(dataDir)
	if err != nil {
		return err
	}
	seed, err := json.MarshalIndent(store.Users, "", " ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(outDir, "seed.json"), seed, 0o644)
}
