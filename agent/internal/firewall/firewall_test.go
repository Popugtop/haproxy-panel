package firewall

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"testing"
)

type fake struct {
	status string
	calls  []string
	err    error
}

func (f *fake) Run(_ context.Context, args ...string) ([]byte, error) {
	f.calls = append(f.calls, strings.Join(args, " "))
	if args[0] == "status" {
		return []byte(f.status), f.err
	}
	return nil, nil
}

const active = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere
[ 2] 7444/tcp                   ALLOW IN    45.88.176.156              # popug-bridges
[ 3] 7444/tcp                   ALLOW IN    10.9.9.9                   # popug-bridges
[ 4] 7444/tcp                   ALLOW IN    203.0.113.5
[ 5] 22/tcp (v6)                ALLOW IN    Anywhere (v6)
[ 6] 7444/tcp (v6)              ALLOW IN    2001:db8::7                # popug-bridges
`

func TestSyncAddsMissingAndRemovesOnlyOwned(t *testing.T) {
	f := &fake{status: active}
	m := &Manager{Run: f}
	res, err := m.Sync(context.Background(), []Rule{{"45.88.176.156", 7444}, {"31.129.103.45", 7444}, {"2001:db8::7", 7444}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Firewall != "ufw" || res.Added != 1 || res.Removed != 1 || res.Total != 3 {
		t.Fatalf("%+v", res)
	}
	want := []string{
		"status numbered",
		"allow from 31.129.103.45 to any port 7444 proto tcp comment popug-bridges",
		"--force delete 3", // 10.9.9.9 больше не мост; чужие правила 22, и 203.0.113.5 без комментария не тронуты
	}
	if fmt.Sprint(f.calls) != fmt.Sprint(want) {
		t.Fatalf("calls: %v", f.calls)
	}
}

func TestSyncFromEmptyAddsAllExistingBridges(t *testing.T) {
	f := &fake{status: "Status: active\n\n[ 1] 22/tcp ALLOW IN Anywhere\n"}
	res, err := (&Manager{Run: f}).Sync(context.Background(), []Rule{{"1.1.1.1", 7443}, {"1.1.1.1", 7444}, {"2.2.2.2", 7444}, {"2.2.2.2", 7444}})
	if err != nil || res.Added != 3 || res.Removed != 0 || res.Total != 3 {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestDeleteGoesFromTheEnd(t *testing.T) {
	st := "Status: active\n[ 2] 7444/tcp ALLOW IN 1.1.1.1 # popug-bridges\n[ 5] 7444/tcp ALLOW IN 2.2.2.2 # popug-bridges\n"
	f := &fake{status: st}
	if _, err := (&Manager{Run: f}).Sync(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(f.calls) != "[status numbered --force delete 5 --force delete 2]" {
		t.Fatalf("%v", f.calls)
	}
}

func TestInactiveOrMissingUfwChangesNothing(t *testing.T) {
	f := &fake{status: "Status: inactive\n"}
	res, err := (&Manager{Run: f}).Sync(context.Background(), []Rule{{"1.1.1.1", 443}})
	if err != nil || res.Firewall != "none" || len(f.calls) != 1 {
		t.Fatalf("%+v %v %v", res, err, f.calls)
	}
	g := &fake{err: &exec.Error{Name: "ufw", Err: exec.ErrNotFound}}
	res, err = (&Manager{Run: g}).Sync(context.Background(), []Rule{{"1.1.1.1", 443}})
	if err != nil || res.Firewall != "none" {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestValidateRejectsGarbage(t *testing.T) {
	for _, bad := range []Rule{{"1.1.1.1; ls", 443}, {"example.com", 443}, {"1.1.1.1", 0}, {"1.1.1.1", 70000}, {"0.0.0.0", 443}, {"127.0.0.1", 443}, {"", 1}} {
		if _, err := Validate([]Rule{bad}); err == nil {
			t.Fatalf("принято: %+v", bad)
		}
	}
	if got, err := Validate([]Rule{{"::ffff:1.2.3.4", 443}}); err != nil || got[0].IP != "1.2.3.4" {
		t.Fatalf("%v %v", got, err)
	}
	if _, err := Validate(make([]Rule, 501)); err == nil {
		t.Fatal("лимит правил не работает")
	}
}
