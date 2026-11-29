package main

// Minimal Telegram Bot API client using only the standard library.
// Docs: https://core.telegram.org/bots/api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

type TG struct {
	token  string
	base   string // https://api.telegram.org (overridable for tests)
	client *http.Client
}

func NewTG(token string) *TG {
	// Long-poll timeout is 50s, so the HTTP timeout must be longer.
	return &TG{token: token, base: "https://api.telegram.org", client: &http.Client{Timeout: 70 * time.Second}}
}

type apiResp struct {
	OK          bool            `json:"ok"`
	Result      json.RawMessage `json:"result"`
	Description string          `json:"description"`
	ErrorCode   int             `json:"error_code"`
}

type Update struct {
	UpdateID      int64          `json:"update_id"`
	Message       *Message       `json:"message"`
	CallbackQuery *CallbackQuery `json:"callback_query"`
}

type Message struct {
	MessageID int64  `json:"message_id"`
	Chat      Chat   `json:"chat"`
	Text      string `json:"text"`
	From      *User  `json:"from"`
}

type Chat struct {
	ID int64 `json:"id"`
}

type User struct {
	FirstName string `json:"first_name"`
}

type CallbackQuery struct {
	ID      string   `json:"id"`
	Data    string   `json:"data"`
	Message *Message `json:"message"`
}

type InlineButton struct {
	Text         string `json:"text"`
	CallbackData string `json:"callback_data"`
}

type InlineKeyboard struct {
	InlineKeyboard [][]InlineButton `json:"inline_keyboard"`
}

func (t *TG) call(ctx context.Context, method string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	url := fmt.Sprintf("%s/bot%s/%s", t.base, t.token, method)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	var r apiResp
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return fmt.Errorf("%s: decode: %w", method, err)
	}
	if !r.OK {
		return fmt.Errorf("%s: telegram error %d: %s", method, r.ErrorCode, r.Description)
	}
	if out != nil {
		return json.Unmarshal(r.Result, out)
	}
	return nil
}

func (t *TG) GetUpdates(ctx context.Context, offset int64, timeout int) ([]Update, error) {
	var ups []Update
	err := t.call(ctx, "getUpdates", map[string]any{
		"offset":          offset,
		"timeout":         timeout,
		"allowed_updates": []string{"message", "callback_query"},
	}, &ups)
	return ups, err
}

func (t *TG) Send(ctx context.Context, chatID int64, html string, kb *InlineKeyboard) (*Message, error) {
	p := map[string]any{
		"chat_id":                  chatID,
		"text":                     html,
		"parse_mode":               "HTML",
		"disable_web_page_preview": true,
	}
	if kb != nil {
		p["reply_markup"] = kb
	}
	var m Message
	err := t.call(ctx, "sendMessage", p, &m)
	return &m, err
}

// SendMarkup sends with any reply_markup (e.g. a reply keyboard).
func (t *TG) SendMarkup(ctx context.Context, chatID int64, html string, markup any) error {
	return t.call(ctx, "sendMessage", map[string]any{
		"chat_id": chatID, "text": html, "parse_mode": "HTML",
		"disable_web_page_preview": true, "reply_markup": markup,
	}, nil)
}

func (t *TG) Edit(ctx context.Context, chatID, msgID int64, html string, kb *InlineKeyboard) error {
	p := map[string]any{
		"chat_id":                  chatID,
		"message_id":               msgID,
		"text":                     html,
		"parse_mode":               "HTML",
		"disable_web_page_preview": true,
	}
	if kb != nil {
		p["reply_markup"] = kb
	}
	return t.call(ctx, "editMessageText", p, nil)
}

func (t *TG) AnswerCallback(ctx context.Context, id, text string) error {
	return t.call(ctx, "answerCallbackQuery", map[string]any{"callback_query_id": id, "text": text}, nil)
}

type BotCommand struct {
	Command     string `json:"command"`
	Description string `json:"description"`
}

func (t *TG) SetCommands(ctx context.Context, cmds []BotCommand) error {
	return t.call(ctx, "setMyCommands", map[string]any{"commands": cmds}, nil)
}
