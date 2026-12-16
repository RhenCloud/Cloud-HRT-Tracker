export default {
  "slots": {
    "root": "relative",
    "item": ""
  },
  "variants": {
    "orientation": {
      "horizontal": {
        "root": "inline-flex items-center gap-1"
      },
      "vertical": {
        "root": "flex flex-col gap-1"
      }
    },
    "fieldGroup": {
      "horizontal": {
        "root": "gap-0 -space-x-px",
        "item": "first:not-nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-e-none not-first:nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-s-none not-first:not-nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-none focus-visible:z-[1] data-[state=on]:z-[1] focus-visible:z-[2]"
      },
      "vertical": {
        "root": "gap-0 -space-y-px",
        "item": "first:not-nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-b-none not-first:nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-t-none not-first:not-nth-last-[1_of_:not(input[aria-hidden],select[aria-hidden])]:rounded-none focus-visible:z-[1] data-[state=on]:z-[1] focus-visible:z-[2]"
      }
    }
  }
}