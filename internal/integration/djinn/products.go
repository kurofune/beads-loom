package djinn

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/kurofune/beads-loom/internal/discovery"
)

const workLabel = "djinn-work"

// ProductsHome is the directory djinn keeps its products under, or "" when the
// user has no home directory.
func ProductsHome() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".djinn")
}

type product struct {
	Name     string `json:"name"`
	Repo     string `json:"repo"`
	WorkList string `json:"work_list"`

	dir string
}

func readProducts(home string) ([]product, []error) {
	if home == "" {
		return nil, nil
	}
	files, _ := filepath.Glob(filepath.Join(home, "products", "*", "product.json"))
	var out []product
	var errs []error
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		one := product{dir: filepath.Dir(file)}
		if err := json.Unmarshal(data, &one); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", file, err))
			continue
		}
		if one.Name == "" || !filepath.IsAbs(one.WorkList) {
			errs = append(errs, fmt.Errorf("%s: no name or no absolute work_list", file))
			continue
		}
		out = append(out, one)
	}
	return out, errs
}

// WorkLists implements integration.WorkLister: the work list of every product
// under <home>/products. djinn works in a bare clone of its own, and the
// clone's origin names the owner's checkout.
//
// A product cloned from a repository inside home is one of djinn's own practice
// products, not a project of the user's, and is left out.
func (p *Provider) WorkLists(ctx context.Context) []discovery.WorkList {
	products, errs := readProducts(p.productsHome)
	for _, err := range errs {
		p.log.Warn("cannot use a djinn product", "err", err)
	}
	var out []discovery.WorkList
	for _, product := range products {
		checkout := originDir(ctx, product.Repo)
		if checkout != "" && within(p.productsHome, checkout) {
			continue
		}
		out = append(out, discovery.WorkList{
			Name:      product.Name,
			Provider:  Name,
			Workdir:   product.WorkList,
			Checkout:  checkout,
			WorkLabel: workLabel,
		})
	}
	return out
}

func originDir(ctx context.Context, repo string) string {
	if !filepath.IsAbs(repo) {
		return ""
	}
	out, err := exec.CommandContext(ctx, "git", "config", "--file", filepath.Join(repo, "config"),
		"--get", "remote.origin.url").Output()
	if err != nil {
		return ""
	}
	origin := strings.TrimPrefix(strings.TrimSpace(string(out)), "file://")
	if !filepath.IsAbs(origin) {
		return ""
	}
	return filepath.Clean(origin)
}

func within(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
