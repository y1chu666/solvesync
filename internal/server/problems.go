package server

import (
	"unicode/utf8"
)

type problemItem struct {
	Category string `json:"category"`
	Title    string `json:"title"`
}

func validLabel(s string) bool {
	n := utf8.RuneCountInString(s)
	return n >= 1 && n <= 100
}
