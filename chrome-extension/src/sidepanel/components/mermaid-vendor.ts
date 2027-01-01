// Keep the import boundary outside the Plasmo alias. Plasmo resolves a direct
// import("mermaid") through the alias synchronously, duplicating it in both shells.
export { default } from "mermaid"
