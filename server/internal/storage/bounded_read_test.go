package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
	"sync"
	"sync/atomic"
	"testing"
)

type countingReadSeekCloser struct {
	r      *bytes.Reader
	reads  *atomic.Int64
	closed *atomic.Bool
}

func (c *countingReadSeekCloser) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	if c.reads != nil && n > 0 {
		c.reads.Add(int64(n))
	}
	return n, err
}

func (c *countingReadSeekCloser) Seek(offset int64, whence int) (int64, error) {
	return c.r.Seek(offset, whence)
}

func (c *countingReadSeekCloser) Close() error {
	if c.closed != nil {
		c.closed.Store(true)
	}
	return nil
}

type fakeBoundedStore struct {
	headFn    func(ctx context.Context, key string) (*ObjectSummary, error)
	openFn    func(ctx context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error)
	headCalls atomic.Int64
	openCalls atomic.Int64
	getCalls  atomic.Int64
}

func (f *fakeBoundedStore) Put(context.Context, string, []byte, string, string) (*ObjectSummary, error) {
	return nil, nil
}
func (f *fakeBoundedStore) Upload(context.Context, UploadInput) (*ObjectSummary, error) {
	return nil, nil
}
func (f *fakeBoundedStore) UploadStream(context.Context, UploadStreamInput) (*ObjectSummary, error) {
	return nil, nil
}
func (f *fakeBoundedStore) Get(context.Context, string) (*ObjectData, error) {
	f.getCalls.Add(1)
	return nil, errors.New("unbounded Get must not be called")
}
func (f *fakeBoundedStore) Head(ctx context.Context, key string) (*ObjectSummary, error) {
	f.headCalls.Add(1)
	if f.headFn != nil {
		return f.headFn(ctx, key)
	}
	return nil, ErrNotFound
}
func (f *fakeBoundedStore) Open(ctx context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error) {
	f.openCalls.Add(1)
	if f.openFn != nil {
		return f.openFn(ctx, key)
	}
	return nil, nil, ErrNotFound
}
func (f *fakeBoundedStore) Delete(context.Context, string) error { return nil }
func (f *fakeBoundedStore) List(context.Context, string) ([]ObjectSummary, error) {
	return nil, nil
}
func (f *fakeBoundedStore) ListPrefixes(context.Context, []string) ([]ObjectSummary, error) {
	return nil, nil
}
func (f *fakeBoundedStore) CheckWritable(context.Context) error { return nil }

func TestReadBoundedValidated_HeadOversizedSkipsOpen(t *testing.T) {
	fs := &fakeBoundedStore{
		headFn: func(_ context.Context, key string) (*ObjectSummary, error) {
			return &ObjectSummary{
				Key:         key,
				Filename:    "huge.pdf",
				Size:        50 << 20,
				ContentType: "application/pdf",
			}, nil
		},
	}

	_, err := ReadBoundedValidated(context.Background(), fs, "schools/s1/homework/huge.pdf", 10<<20, []string{"application/pdf"})
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("expected ErrTooLarge, got %v", err)
	}
	if fs.headCalls.Load() != 1 {
		t.Fatalf("expected 1 Head call, got %d", fs.headCalls.Load())
	}
	if fs.openCalls.Load() != 0 || fs.getCalls.Load() != 0 {
		t.Fatalf("expected 0 Open/Get calls on Head size rejection, got open=%d get=%d", fs.openCalls.Load(), fs.getCalls.Load())
	}
}

func TestReadBoundedValidated_TOCTOUGrowthAbortsAtMaxBytesPlusOne(t *testing.T) {
	const maxBytes int64 = 1024
	payload := append([]byte("%PDF-1.7\n"), bytes.Repeat([]byte("A"), 8192)...)
	var bytesRead atomic.Int64
	var closed atomic.Bool

	fs := &fakeBoundedStore{
		headFn: func(_ context.Context, key string) (*ObjectSummary, error) {
			return &ObjectSummary{
				Key:         key,
				Filename:    "growing.pdf",
				Size:        512, // Stale smaller size before TOCTOU append
				ContentType: "application/pdf",
			}, nil
		},
		openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error) {
			return &countingReadSeekCloser{
					r:      bytes.NewReader(payload),
					reads:  &bytesRead,
					closed: &closed,
				}, &ObjectSummary{
					Key:         key,
					Filename:    "growing.pdf",
					Size:        512,
					ContentType: "application/pdf",
				}, nil
		},
	}

	_, err := ReadBoundedValidated(context.Background(), fs, "schools/s1/homework/growing.pdf", maxBytes, []string{"application/pdf"})
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("expected ErrTooLarge on TOCTOU growth, got %v", err)
	}
	if got := bytesRead.Load(); got > maxBytes+1 {
		t.Fatalf("expected at most %d bytes read, got %d", maxBytes+1, got)
	}
	if !closed.Load() {
		t.Fatalf("expected stream to be closed after TOCTOU rejection")
	}
}

func TestReadBoundedValidated_DisallowedMIMEAbortsWithin512Bytes(t *testing.T) {
	// 1 MiB ELF binary disguised as a PNG image
	payload := append([]byte{0x7f, 'E', 'L', 'F', 0x02, 0x01, 0x01, 0x00}, bytes.Repeat([]byte{0x00}, 1<<20)...)
	var bytesRead atomic.Int64
	var closed atomic.Bool

	fs := &fakeBoundedStore{
		headFn: func(_ context.Context, key string) (*ObjectSummary, error) {
			return &ObjectSummary{
				Key:         key,
				Filename:    "fake.png",
				Size:        int64(len(payload)),
				ContentType: "image/png",
			}, nil
		},
		openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error) {
			return &countingReadSeekCloser{
					r:      bytes.NewReader(payload),
					reads:  &bytesRead,
					closed: &closed,
				}, &ObjectSummary{
					Key:         key,
					Filename:    "fake.png",
					Size:        int64(len(payload)),
					ContentType: "image/png",
				}, nil
		},
	}

	_, err := ReadBoundedValidated(context.Background(), fs, "schools/s1/homework/fake.png", 4<<20, []string{"image/*"})
	if !errors.Is(err, ErrUnsupportedMediaType) {
		t.Fatalf("expected ErrUnsupportedMediaType, got %v", err)
	}
	if got := bytesRead.Load(); got > 512 {
		t.Fatalf("expected <= 512 bytes read before MIME rejection, got %d", got)
	}
	if !closed.Load() {
		t.Fatalf("expected stream to be closed on MIME rejection")
	}
}

func TestReadBoundedValidated_EmptyAndMissingObjects(t *testing.T) {
	t.Run("empty reported by Head skips Open", func(t *testing.T) {
		fs := &fakeBoundedStore{
			headFn: func(_ context.Context, key string) (*ObjectSummary, error) {
				return &ObjectSummary{Key: key, Filename: "empty.pdf", Size: 0, ContentType: "application/pdf"}, nil
			},
		}
		_, err := ReadBoundedValidated(context.Background(), fs, "empty.pdf", 1024, []string{"application/pdf"})
		if !errors.Is(err, ErrEmptyObject) {
			t.Fatalf("expected ErrEmptyObject, got %v", err)
		}
		if fs.openCalls.Load() != 0 {
			t.Fatalf("expected 0 Open calls for Head-reported empty file, got %d", fs.openCalls.Load())
		}
	})

	t.Run("empty stream after unknown Head size returns ErrEmptyObject", func(t *testing.T) {
		fs := &fakeBoundedStore{
			headFn: func(_ context.Context, key string) (*ObjectSummary, error) {
				return &ObjectSummary{Key: key, Filename: "empty.pdf", Size: -1, ContentType: "application/pdf"}, nil
			},
			openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *ObjectSummary, error) {
				return &countingReadSeekCloser{r: bytes.NewReader(nil)}, &ObjectSummary{Key: key, Size: -1}, nil
			},
		}
		_, err := ReadBoundedValidated(context.Background(), fs, "empty.pdf", 1024, []string{"application/pdf"})
		if !errors.Is(err, ErrEmptyObject) {
			t.Fatalf("expected ErrEmptyObject, got %v", err)
		}
	})

	t.Run("missing object returns ErrNotFound", func(t *testing.T) {
		fs := &fakeBoundedStore{
			headFn: func(context.Context, string) (*ObjectSummary, error) {
				return nil, ErrNotFound
			},
		}
		_, err := ReadBoundedValidated(context.Background(), fs, "missing.pdf", 1024, []string{"application/pdf"})
		if !errors.Is(err, ErrNotFound) {
			t.Fatalf("expected ErrNotFound, got %v", err)
		}
		if fs.openCalls.Load() != 0 {
			t.Fatalf("expected 0 Open calls for missing object, got %d", fs.openCalls.Load())
		}
	})
}

func TestReadBoundedValidated_OfficeOpenXMLCompatibility(t *testing.T) {
	// Minimal ZIP local file header magic bytes (PK\x03\x04...) that http.DetectContentType sniffs as application/zip.
	zipPayload := append([]byte{'P', 'K', 0x03, 0x04, 0x14, 0x00, 0x00, 0x00}, bytes.Repeat([]byte("word/document.xml"), 8)...)

	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	officeAllowed := []string{
		"application/pdf",
		mimeDOCX,
		mimePPTX,
	}

	t.Run("DOCX accepted via metadata ContentType", func(t *testing.T) {
		key := "schools/s1/homework/hw1/report.docx"
		if _, err := store.Put(context.Background(), key, zipPayload, mimeDOCX, "report.docx"); err != nil {
			t.Fatalf("Put: %v", err)
		}
		obj, err := ReadBoundedValidated(context.Background(), store, key, 1<<20, officeAllowed)
		if err != nil {
			t.Fatalf("expected DOCX to be accepted, got %v", err)
		}
		if !bytes.Equal(obj.Body, zipPayload) {
			t.Fatalf("body mismatch")
		}
	})

	t.Run("PPTX accepted via safe extension even with octet-stream metadata", func(t *testing.T) {
		key := "schools/s1/textbook-docs/t1/slides.pptx"
		if _, err := store.Put(context.Background(), key, zipPayload, "application/octet-stream", "slides.pptx"); err != nil {
			t.Fatalf("Put: %v", err)
		}
		obj, err := ReadBoundedValidated(context.Background(), store, key, 1<<20, officeAllowed)
		if err != nil {
			t.Fatalf("expected PPTX to be accepted, got %v", err)
		}
		if obj.ContentType != mimePPTX {
			t.Fatalf("expected resolved ContentType %q, got %q", mimePPTX, obj.ContentType)
		}
	})

	t.Run("plain ZIP archive rejected when only Office/PDF allowed", func(t *testing.T) {
		key := "schools/s1/homework/hw1/archive.zip"
		if _, err := store.Put(context.Background(), key, zipPayload, "application/zip", "archive.zip"); err != nil {
			t.Fatalf("Put: %v", err)
		}
		_, err := ReadBoundedValidated(context.Background(), store, key, 1<<20, officeAllowed)
		if !errors.Is(err, ErrUnsupportedMediaType) {
			t.Fatalf("expected ErrUnsupportedMediaType for plain zip, got %v", err)
		}
	})
}

func TestReadBoundedValidated_ConcurrentOversizedRequestsStayBounded(t *testing.T) {
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	// Put a 2 MiB PDF and read with a 1 MiB cap concurrently 20 times.
	payload := append([]byte("%PDF-1.7\n"), bytes.Repeat([]byte("X"), 2<<20)...)
	key := "schools/s1/homework/hw1/big.pdf"
	if _, err := store.Put(context.Background(), key, payload, "application/pdf", "big.pdf"); err != nil {
		t.Fatalf("Put: %v", err)
	}

	var wg sync.WaitGroup
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := ReadBoundedValidated(context.Background(), store, key, 1<<20, []string{"application/pdf"})
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		if !errors.Is(err, ErrTooLarge) {
			t.Fatalf("expected ErrTooLarge, got %v", err)
		}
	}
}
