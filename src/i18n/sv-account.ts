// Konto och språk (inställningssidan).
import type { Messages } from "./index.ts";

export const account: Messages["account"] = {
	title: "Konto",
	signedInAs: "Inloggad som {name}",
	language: "Språk",
	languageAuto: "Auto",
	languageHelp: "Auto följer webbläsaren. Coachen svarar på samma språk.",
	changePassword: "Byt lösenord",
	currentPassword: "Nuvarande lösenord",
	newPassword: "Nytt lösenord",
	confirmPassword: "Upprepa nytt lösenord",
	passwordRules: "Minst 10 tecken.",
	cancel: "Avbryt",
	savePassword: "Byt lösenord",
	passwordChanged: "Lösenordet är bytt. Andra enheter har loggats ut.",
	errors: {
		wrong_password: "Nuvarande lösenord stämmer inte.",
		too_short: "Det nya lösenordet måste ha minst 10 tecken.",
		too_long: "Det nya lösenordet är för långt.",
		same_as_username: "Lösenordet får inte vara samma som användarnamnet.",
		mismatch: "De nya lösenorden matchar inte.",
		rate_limited: "För många försök. Försök igen om några minuter.",
		offline: "Du är offline. Försök igen när du har anslutning.",
		failed: "Det gick inte att byta lösenord.",
		language: "Det gick inte att spara språket.",
	},
	signOut: "Logga ut",
	signOutHelp:
		"Tar bort kontots data från den här enheten. Osynkade ändringar skickas först.",
};
